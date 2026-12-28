/**
 * Team tasks: keeps the assignments for people current from the records that show a person is needed, and checks the
 * ones marked done. It writes ov.team_tasks, and closes a ticket once its page was read again and no longer shows the
 * problem. It contacts nobody and releases nothing: when a dependency is resolved, selection reads the held work
 * again by itself and checks its relevance, quality and permissions before anything is made of it.
 *
 * Every task has a record behind it:
 * - what holds prepared work back (the blockers model the Overview shows): a task for Legiit's developers for an
 *   interface they have to build, with the handoff; a task for the owner for each permission or connection that
 *   real pieces wait for;
 * - open tickets: one task per kind of problem, with example pages and the change to ask for;
 * - the blog backlog: an editorial brief for a writer for the few most valuable prepared improvements, ranked by the
 *   search evidence each article carries. Everything below the cut stays in the backlog.
 * - tracking that Legiit's own Matomo does not record yet: one task for a developer per gap, with the steps and the
 *   check the gap itself states. Nothing before Matomo is connected: connecting it is the owner's own step.
 *
 * A need that goes away closes its task: as checked when the task's own check passes, as withdrawn otherwise. A task
 * a person finished or dismissed is left as they left it. A need that returns after Overvoid closed its task gets a
 * new task under the next key (the helper never reopens one).
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { evidenceClassOfEnv, type EvidenceClass } from "../../core/types";
import { isBlogPage } from "../../families/blog-pages";
import { matomoGaps, matomoState } from "../../measurement/matomo-gaps";
import { blockerTaskKey, blockers, type BlockerGroup, type Blockers } from "../../web/dashboard/blockers";
import { integrationFacts, integrationViews, type IntegrationView } from "../../web/dashboard/integrations";
import { operationName } from "../../web/dashboard/operations";
import type { Handler } from "../runner";
import { linkEdits } from "../../legiit/link-edits";
import { readyLinks } from "../../web/dashboard/links";
import { recordVerification, upsertTeamTask, type Department, type TaskState, type TeamTaskBody, type TeamTaskInput } from "../team-tasks";

/**
 * How many editorial briefs are open at once. A limit on work in progress, not a quota and not a schedule: the next
 * most valuable article gets its brief only when a writer finishes or dismisses one, so the pace is the team's own.
 * Five is a labelled starting assumption (no record exists yet of how many briefs Legiit's writers finish); each brief
 * says so and says how many more improvements are prepared (owner decisions 20 and 22).
 */
export const BRIEFS_AT_ONCE = 5;
/** The source kinds this job writes and closes. Tasks other jobs write (strategy, campaigns) are theirs. */
const MINE = ["blocker", "handoff", "ticket_group", "editorial_brief", "measurement_gap", "article", "links"];
const EXAMPLES = 8;

type Verification = { at?: string; ok?: boolean; detail?: string; pending?: boolean; withdrawn?: boolean };
type Existing = { id: string; key: string; state: TaskState; source: { kind?: string; ref?: string }; verify: Record<string, any>; verification: Verification | null; completed_at: Date | null };
type Check = { ok: boolean; detail: string; pending?: boolean };
/** A task to write. `renew`: the need is new compared with a task of the same key that a person already finished. */
type Wanted = TeamTaskInput & { renew?: boolean };

const count = (n: number, one_: string, many = `${one_}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one_ : many}`;
const num = (n: number) => Math.round(n).toLocaleString("en-US");
const cap = (s: string) => s.replace(/^./, (ch) => ch.toUpperCase());
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, "")}${x.pathname === "/" ? "" : x.pathname}`;
  } catch {
    return u;
  }
};
const baseKey = (key: string) => key.replace(/#\d+$/, "");
const generation = (key: string) => Number(/#(\d+)$/.exec(key)?.[1] ?? 1);

// --- What holds prepared work back ---------------------------------------------------------------------------------

/** The blog publishing interface, as the developer handoff asks for it (docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md, ticket 2). */
function blogHandoff(g: BlockerGroup): Pick<TeamTaskBody, "problem" | "instructions" | "urls" | "expected" | "criteria"> {
  return {
    problem: `Legiit's blog has no publishing interface, so nothing Overvoid prepares for the blog can reach it. ${cap(g.what)} ${g.count === 1 ? "is" : "are"} prepared and waiting. Overvoid can read the public blog, but it cannot read an article's exact current version or change anything.`,
    instructions: [
      "Send Legiit's developers the message in section 1 of the developer handoff, with the handoff zip attached. This job is ticket 2 in it.",
      "Developers: build the interface described in contracts/blog-api.md, at a base address you choose. Overvoid's proposal is https://legiit.com/api/overvoid/blog/v1.",
      "It has seven calls: create a draft (POST /posts), publish a draft (POST /posts/{id}/publish), change a post (PUT /posts/{id} with If-Match), list revisions (GET /posts/{id}/revisions), roll back (POST /posts/{id}/rollback), get a post (GET /posts/{id}) and find a post (GET /posts?externalRef= or ?url=).",
      "Issue one token for the blog collection only, with the scopes blog.posts:read and blog.posts:write. It must not reach orders, users, messages, services or payments.",
      "Every POST and PUT honours Idempotency-Key. A change whose If-Match is not the current revision is refused with 412 and changes nothing. The contract lists every error.",
      "Check it yourselves: OV_CONTRACT_TOKEN=<token> node overvoid-contract-check.mjs --interface blog --base <base address> must exit 0, on staging and then on production. Add --post-id <id> to also read an existing post, its revisions and its lookups.",
      "Send the base address and the token to Chris through the password manager, never in Slack or email.",
      'Chris: enter both in Overvoid under Accounts, Legiit blog, then allow "Change a published article" there.',
    ],
    urls: [
      { label: "Developer tickets in Overvoid", url: "/settings/developers" },
      { label: "Legiit blog connection in Overvoid", url: "/accounts/blog" },
      { label: "Handoff document, in Overvoid's repository", url: "docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md" },
      { label: "Blog contract, in Overvoid's repository", url: "docs/contracts/blog-api.md" },
      { label: "The same contract as OpenAPI 3.1", url: "docs/contracts/openapi/blog-api.openapi.json" },
      { label: "Handoff zip, built from the repository with pnpm handoff:zip", url: "dist/legiit-overvoid-developer-handoff.zip" },
    ],
    expected: "The blog is connected in Overvoid, and Overvoid can read each article's current version.",
    criteria: ["The checker exits 0 against production with --interface blog.", "Accounts, Legiit blog shows the blog as connected in Overvoid."],
  };
}

function blockerTasks(b: Blockers, evidenceClass: EvidenceClass): TeamTaskInput[] {
  const out: TeamTaskInput[] = [];
  for (const g of b.groups) {
    if (!g.integration || !["developer", "permission", "connection", "provider"].includes(g.kind)) continue;
    const shown = g.pieces.slice(0, 3);
    const evidence: TeamTaskBody["evidence"] = [
      { text: `${cap(g.what)} ${g.count === 1 ? "waits" : "wait"} for this${g.drafted ? `, ${num(g.drafted)} of them already written as a private draft` : ""}.`, url: `/team/blockers?open=${encodeURIComponent(g.key)}` },
      ...shown.map((p) => ({ text: `${cap(p.noun)}: ${clip(p.title, 180)}`, url: p.href })),
      ...(g.count > shown.length ? [{ text: `And ${num(g.count - shown.length)} more, listed in Overvoid.`, url: `/team/blockers?open=${encodeURIComponent(g.key)}` }] : []),
    ];
    const common = { value: Math.round(g.value * 1000) / 1000, valueBasis: clip(g.valueBasis, 400), evidenceClass };
    const tail = { importance: g.why, unlocks: g.unlocks, meanwhile: g.meanwhile };
    if (g.kind === "developer") {
      const blog = g.integration === "blog";
      const own = blog
        ? blogHandoff(g)
        : {
            problem: g.missing,
            instructions: g.how,
            urls: [...(g.action ? [{ label: g.action.label, url: g.action.href }] : []), ...g.more.map((m) => ({ label: m.label, url: m.href })), { label: "Handoff document, in Overvoid's repository", url: "docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md" }],
            expected: `${g.integrationTitle} is connected in Overvoid.`,
            criteria: [`Accounts, ${g.integrationTitle} shows it as connected in Overvoid.`],
          };
      out.push({
        key: blockerTaskKey(g.key),
        title: clip(blog ? `Build the blog publishing interface: ${g.what} wait for it` : `${g.title}: ${g.what} wait for it`, 200),
        department: "developer",
        ...common,
        body: { ...own, evidence, ...tail },
        source: { kind: "handoff", ref: g.key },
        verify: { kind: "integration", integration: g.integration },
      });
      continue;
    }
    const owner = g.kind !== "provider";
    const tick = g.operation ? operationName(g.operation) : null;
    out.push({
      key: blockerTaskKey(g.key),
      title: clip(g.title, 200),
      department: "owner",
      ...common,
      body: {
        problem: g.missing,
        evidence,
        instructions: g.how,
        urls: [...(g.action ? [{ label: g.action.label, url: g.action.href }] : []), ...g.more.map((m) => ({ label: m.label, url: m.href }))],
        expected: g.kind === "permission" ? "The permission is given and Overvoid has confirmed that it works." : owner ? "The account is connected, the permission is given and Overvoid has confirmed that it works." : `${g.integrationTitle} has approved Overvoid's access.`,
        criteria: owner ? [tick ? `"${tick}" is ticked for the account under Accounts, ${g.integrationTitle}.` : `Accounts, ${g.integrationTitle} shows what Overvoid may do.`, "Accounts shows the permission as working."] : [`Accounts, ${g.integrationTitle} no longer says it waits for approval.`],
        ...tail,
      },
      source: { kind: "blocker", ref: g.key },
      verify: owner && g.operation ? { kind: "grant", operation: g.operation, identity: g.identity, integration: g.integration } : { kind: "integration", integration: g.integration },
    });
  }
  return out;
}

// --- Tickets: one task per kind of problem ---------------------------------------------------------------------------

interface TicketTask {
  department: Department;
  title: (n: number) => string;
  problem: string;
  importance: string;
  steps: string[];
  expected: string;
  criteria: string[];
  unlocks: string;
}
/** Kinds that make no assignment: a page waiting for Overvoid's own check, and gaps in the catalog (Overvoid never asks anyone to recruit sellers). */
const NO_TASK = new Set(["unverified_destination", "demand_without_supply", "thin_subcategory"]);
const sharePreview = "Links to these pages work as they should when people share them, and Overvoid may link to them.";
const TICKET_TASKS: Record<string, TicketTask> = {
  relative_og_url: {
    department: "developer",
    title: (n) => `Give ${count(n, "page")} a full share address`,
    problem: "These pages tell social networks and chat apps their address (og:url) without the https://legiit.com part. The Open Graph standard asks for a full address, so a shared link can be previewed or counted as a different page.",
    importance: "Every share of these pages, by a buyer, a seller or Overvoid, depends on this tag.",
    steps: ["Set og:url to the page's full address, starting with https://legiit.com/.", "It is usually one line in the page template. Fix it there and every page listed is fixed."],
    expected: "Every page gives its own full address as og:url.",
    criteria: ["On each page, og:url starts with https://legiit.com/ and is the page's own address."],
    unlocks: sharePreview,
  },
  category_lists_everything: {
    department: "developer",
    title: (n) => `Make ${count(n, "category page")} list its own category`,
    problem: "These category pages show no heading with the category's name and list the whole marketplace, so a visitor who asked for one kind of service sees all of them.",
    importance: "A buyer who lands here does not find what the link promised. Overvoid does not send anyone to these pages while they are like this.",
    steps: ["Filter each listing to its own category.", "Give each page a heading with the category's name."],
    expected: "Each category page lists only its category, under a heading with its name.",
    criteria: ["Each page has a heading with its category's name.", "Each page lists only services of that category."],
    unlocks: "Overvoid can send buyers who ask for that kind of service to these pages.",
  },
  empty_inventory: {
    department: "developer",
    title: (n) => `Hide ${count(n, "category page")} that ${n === 1 ? "lists" : "list"} no services`,
    problem: "These category pages are public and list no services.",
    importance: "A buyer who lands on an empty page leaves. Overvoid never links to a page with nothing to order.",
    steps: ["Take each empty page out of the menu and the site map, or send it to its parent category, for as long as it lists nothing."],
    expected: "No public category page is empty.",
    criteria: ["Each page lists at least one service, or is no longer linked or listed."],
    unlocks: "Visitors and search engines stop landing on empty pages.",
  },
  missing_canonical: {
    department: "developer",
    title: (n) => `Give ${count(n, "page")} a main address for search engines`,
    problem: "These pages do not name their main address (a canonical link), so search engines may treat copies of the same page as separate pages.",
    importance: "Search engines split a page's standing across its copies.",
    steps: ['Add <link rel="canonical"> with the page\'s full address to each page.'],
    expected: "Every page names its main address.",
    criteria: ["Each page has one canonical link with its own full address."],
    unlocks: "Search results show one address for each page.",
  },
  soft_404: {
    department: "developer",
    title: (n) => `Make ${count(n, "missing page")} answer as missing`,
    problem: "These addresses show a not-found page but answer as if the page existed, so search engines keep them and links to them look healthy.",
    importance: "Visitors land on a dead end, and nothing warns the people who link there.",
    steps: ["Answer with status 404, or redirect to the page that replaced it."],
    expected: "A missing page answers 404 or redirects.",
    criteria: ["Each address answers 404 or redirects to a working page."],
    unlocks: "Overvoid and search engines can tell these pages are gone.",
  },
  login_gated: {
    department: "developer",
    title: (n) => `Let visitors see ${count(n, "page")} without signing in`,
    problem: "A visitor who is not signed in gets a sign-in form on these pages.",
    importance: "Someone who follows a link here cannot see the offer. Overvoid never links to a page a visitor cannot open.",
    steps: ["Let a signed-out visitor see the page, or tell Chris these pages are meant to be private so links point elsewhere."],
    expected: "A signed-out visitor sees the page, or nothing links to it.",
    criteria: ["Each page shows its content to a signed-out visitor."],
    unlocks: "Overvoid can send buyers to these pages.",
  },
  app_shell_empty: {
    department: "developer",
    title: (n) => `Fix ${count(n, "page")} that ${n === 1 ? "stays" : "stay"} blank`,
    problem: "After these pages finish loading, the main part of the page shows no text, no heading and no services.",
    importance: "A visitor sees an empty page. Overvoid never links to one.",
    steps: ["Find out why the main part of the page never fills in, and fix it."],
    expected: "Each page shows its content.",
    criteria: ["Each page shows a heading and its content once it has loaded."],
    unlocks: "Overvoid can send buyers to these pages.",
  },
  malformed_feed: {
    department: "developer",
    title: () => "Make the blog feed valid",
    problem: "The blog's feed is not valid, so programs that read it, Overvoid included, can miss articles.",
    importance: "Overvoid follows the blog through this feed to keep its proposals for each article current.",
    steps: ["Serve /blogs.xml as valid RSS: an <rss> root, dates with a time zone, and items beside each other instead of nested."],
    expected: "The feed is valid RSS.",
    criteria: ["A feed validator accepts /blogs.xml."],
    unlocks: "Overvoid reads every article reliably.",
  },
  destination_failing: {
    department: "developer",
    title: (n) => `Fix ${count(n, "page")} Overvoid links to that stopped working`,
    problem: "These pages passed Overvoid's check before and fail it now: the page no longer shows its offer as a visitor sees it.",
    importance: "Work that links to them is held until they pass again.",
    steps: ["Open each page signed out and see what a visitor sees.", "Restore the page, or redirect it to the page that replaced it."],
    expected: "Each page shows its offer to a signed-out visitor.",
    criteria: ["Overvoid's next check of each page passes."],
    unlocks: "Work that links to these pages can go ahead again.",
  },
  tracking_loss: {
    department: "developer",
    title: (n) => `Restore tracking on ${count(n, "page")}`,
    problem: "Visits to these pages stopped being reported.",
    importance: "Without them Overvoid cannot tell which work brings visitors here, so those results read as unknown.",
    steps: ["Check that the tracking tag is still on each page and still loads."],
    expected: "Visits to these pages are reported again.",
    criteria: ["A visit to each page appears in Overvoid within a day."],
    unlocks: "Results for these pages can be measured again.",
  },
  seo_low_ctr: {
    department: "marketer",
    title: (n) => `Rewrite the search ${n === 1 ? "title" : "titles"} of ${count(n, "page")} people see in Google but rarely open`,
    problem: "These Legiit pages appear in search results, and fewer people open them than open other Legiit pages at the same position.",
    importance: "The searchers are already there. A title and description that answer what they searched for turn the same position into more visits, at no cost.",
    steps: ["For each page, read the searches it appears for and what the title and description promise today.", "Rewrite the title and the description so they answer those searches in the searcher's own words.", "Keep the promise the page keeps. Do not add a claim the page does not support."],
    expected: "Each page's title and description match the searches it appears for.",
    criteria: ["Each page listed has a new title and description.", "Each still describes what is on the page."],
    unlocks: "More of the people who already see these pages in search open them.",
  },
  seo_page_losing_clicks: {
    department: "marketer",
    title: (n) => `Find out why ${count(n, "page")} lost visits from Google`,
    problem: "These Legiit pages got clearly fewer search clicks in the latest period than in the one before.",
    importance: "Each of these pages was bringing visitors and is bringing fewer.",
    steps: ["For each page, search for what it used to be found for and look at what ranks above it now.", "Bring the page up to what those results offer: fresher facts, a clearer answer, missing sections.", "Where the page is a category or a service, check that its listing still has services."],
    expected: "Each page is as useful as what now ranks for its searches.",
    criteria: ["Each page listed has been compared with the current results and updated where it fell short."],
    unlocks: "The pages can win back the visits they lost.",
  },
  ai_wrong_fact: {
    department: "marketer",
    title: (n) => `Correct ${count(n, "wrong fact")} AI assistants state about Legiit`,
    problem: "AI assistants answered a question about Legiit with a fact that differs from what Legiit's own records say.",
    importance: "People now ask assistants before they visit a site. A wrong price or a wrong feature reaches them before Legiit does.",
    steps: ["For each fact, find the public Legiit page that should state it and make it state it plainly.", "Where no public page states it, add it to the page a buyer would expect it on."],
    expected: "Legiit's public pages state each fact plainly.",
    criteria: ["Each fact listed is stated on a public Legiit page."],
    unlocks: "Assistants that read Legiit's pages have the right fact to repeat.",
  },
  support_routing: {
    department: "other",
    title: (n) => `Answer ${count(n, "customer")} who asked for help in public`,
    problem: "These people asked about support, a refund, a dispute or selling, in public. Overvoid does not answer such requests: they belong to Legiit's support.",
    importance: "A person waiting for help in public is seen by everyone who reads the thread.",
    steps: ["Open each thread.", "Answer through Legiit's support, as you normally would."],
    expected: "Each person has an answer from Legiit's support.",
    criteria: ["Each thread listed has been handled by support."],
    unlocks: "Nothing for Overvoid. It never replies to these.",
  },
};

/** How often a page was shown in search, from the line a finding records. */
const timesShown = (quote: string): number => Number(/(\d+) impressions|impressions (\d+)/.exec(quote)?.slice(1).find(Boolean) ?? 0);

/** What Overvoid saw, in a person's words, from the line recorded on the ticket. */
function seen(kind: string, quote: string): string {
  const own = new RegExp(`(?:^|; )${kind}: ([^;]+)`).exec(quote)?.[1];
  if (own) return own.trim();
  const ctr = /CTR ([\d.]+)% vs ([\d.]+)% expected; (\d+) impressions/.exec(quote);
  if (ctr) return `shown ${num(Number(ctr[3]))} times in search and opened ${ctr[1]}% of the time. Legiit pages at the same position get ${ctr[2]}%.`;
  const drop = /clicks (\d+) → (\d+); impressions (\d+)/.exec(quote);
  if (drop) return `search clicks fell from ${num(Number(drop[1]))} to ${num(Number(drop[2]))}. It was shown ${num(Number(drop[3]))} times in search.`;
  return clip(quote.replace(/\s+/g, " ").trim(), 200);
}

/** The tickets about a page in search, each with the kind of finding it rests on. */
const SEARCH_TICKETS: Record<string, string> = { seo_low_ctr: "low_ctr", seo_page_losing_clicks: "page_losing_clicks" };

/**
 * What Google's latest reading says about each page these tickets name, keyed by ticket kind and page. A ticket keeps
 * the words of the reading that opened it, which may be Bing's or long past (Bing's first reading goes back more than
 * a year); a task about Google must rest on what Google shows now (D-105). Of one reading's searches, the one the page
 * was shown for most often is told.
 */
async function googleNow(c: pg.PoolClient, now: Date): Promise<Map<string, string>> {
  const rows = await all<{ kind: string; url: string; quote: string; query: string | null; country: string | null; observed_at: Date }>(
    c,
    `select f.kind, f.url, f.quote, f.meta->>'query' as query, f.meta->>'country' as country, f.observed_at from ov.findings f join ov.sources s on s.id = f.source_id
      where f.kind = any($1::text[]) and s.kind = 'gsc.pages' and f.fresh_until > $2 order by f.observed_at desc`,
    [Object.values(SEARCH_TICKETS), now],
  );
  const out = new Map<string, { at: number; shown: number; text: string }>();
  for (const r of rows) {
    const key = `seo_${r.kind}:${r.url}`;
    const at = new Date(r.observed_at).getTime();
    const shown = timesShown(r.quote);
    const had = out.get(key);
    if (had && (had.at > at || had.shown >= shown)) continue;
    const search = r.query ? `for "${clip(r.query, 80)}"${r.country && !["unknown", "zzz"].includes(r.country.toLowerCase()) ? ` (${r.country.toUpperCase()})` : ""}, ` : "";
    out.set(key, { at, shown, text: `${search}${seen(r.kind, r.quote)}` });
  }
  return new Map([...out].map(([k, v]) => [k, v.text]));
}

async function ticketTasks(c: pg.PoolClient, existing: Existing[], evidenceClass: EvidenceClass, now: Date): Promise<Wanted[]> {
  const google = await googleNow(c, now);
  const open = await all<{ kind: string; url: string; detail: Record<string, any> | null; rendered: boolean; created_at: Date }>(
    c,
    `select kind, url, detail, created_at, dedupe_key = kind || ':' || url || ':site_issue:' || kind as rendered from ov.tickets where state = 'open' and not (kind = any($1::text[])) order by kind, created_at, url`,
    [[...NO_TASK]],
  );
  // A search ticket Google's current reading does not bear out is no task.
  const rows = open.filter((r) => !SEARCH_TICKETS[r.kind] || google.has(`${r.kind}:${r.url}`));
  const kinds = new Map<string, typeof rows>();
  for (const r of rows) kinds.set(r.kind, [...(kinds.get(r.kind) ?? []), r]);
  // A task only a person can judge ends when they mark it done: nothing closes its tickets. Problems of the same kind
  // found after that are a new task for those pages only, so what was handled is not handed out a second time.
  const finished = new Map<string, Date>();
  for (const t of existing) {
    if (t.source.kind !== "ticket_group" || t.state !== "done" || !t.completed_at || (t.verify?.kind ?? "none") !== "none") continue;
    const kind = String(t.source.ref);
    const at = new Date(t.completed_at);
    if (!finished.has(kind) || finished.get(kind)! < at) finished.set(kind, at);
  }
  const out: Wanted[] = [];
  for (const [kind, every] of kinds) {
    const since = finished.get(kind) ?? null;
    const xs = since ? every.filter((x) => new Date(x.created_at) > since) : every;
    if (!xs.length) continue;
    const n = kind === "destination_failing" ? new Set(xs.map((x) => x.url)).size : xs.length;
    const said = (x: (typeof xs)[number]): string | null => google.get(`${kind}:${x.url}`) ?? (x.detail?.quote ? seen(kind, String(x.detail.quote)) : null);
    const shown = (x: (typeof xs)[number]) => Number(/shown ([\d,]+) times/.exec(said(x) ?? "")?.[1]?.replace(/,/g, "") ?? 0);
    const sorted = SEARCH_TICKETS[kind] ? [...xs].sort((a, b) => shown(b) - shown(a)) : xs;
    const t: TicketTask = TICKET_TASKS[kind] ?? {
      department: "developer",
      title: (k) => `${cap(kind.replace(/_/g, " "))}: ${count(k, "page")}`,
      problem: clip(String(xs[0]!.detail?.summary ?? `${kind.replace(/_/g, " ")} on ${n === 1 ? "this page" : "these pages"}`), 400),
      importance: "Overvoid found this on Legiit's own pages while checking where it may send visitors.",
      steps: ["Open each page and see what Overvoid recorded.", "Fix the page, or tell Chris it is as intended."],
      expected: "The pages no longer show the problem.",
      criteria: ["Each page listed has been looked at and fixed or accepted."],
      unlocks: "Overvoid can rely on these pages.",
    };
    const rendered = xs.every((x) => x.rendered);
    const from = `${rendered ? "Overvoid found each one by opening the page as a visitor does." : SEARCH_TICKETS[kind] ? "From Google's latest reading of Legiit's pages." : "From Overvoid's own readings."}${since ? ` All found after the earlier task of this kind was marked done on ${since.toISOString().slice(0, 10)}.` : ""}`;
    out.push({
      key: `ticket:${kind}`,
      title: clip(t.title(n), 200),
      department: t.department,
      value: n,
      valueBasis: `${count(n, kind === "support_routing" ? "request" : kind === "ai_wrong_fact" ? "fact" : "page")} affected. ${from}`,
      body: {
        problem: t.problem,
        evidence: [
          { text: `${count(n, kind === "support_routing" ? "request" : kind === "ai_wrong_fact" ? "fact" : "page")}. ${from}` },
          ...sorted.slice(0, EXAMPLES).map((x) => ({ text: `${pathOf(x.url)}${said(x) ? `: ${said(x)}` : ""}`, url: /^https?:\/\//.test(x.url) ? x.url : null })),
          ...(n > EXAMPLES ? [{ text: `And ${num(n - EXAMPLES)} more. The full list is in Overvoid under Settings, For developers.`, url: "/settings/developers" }] : []),
        ],
        importance: t.importance,
        instructions: [...t.steps, ...(rendered ? ["Mark this task done. Overvoid opens the pages again on its next pass and checks them itself."] : [])],
        urls: [{ label: "Every page, in Overvoid", url: "/settings/developers" }],
        expected: t.expected,
        criteria: t.criteria,
        unlocks: t.unlocks,
        meanwhile: "Overvoid keeps checking these pages and links only to pages that pass its check.",
      },
      source: { kind: "ticket_group", ref: kind },
      verify: rendered ? { kind: "tickets", ticketKind: kind } : { kind: "none" },
      evidenceClass,
      ...(since ? { renew: true } : {}),
    });
  }
  return out;
}

/**
 * Keeps each ticket for a page problem in step with Overvoid's newest reading of that page. It closes the ticket once a
 * later reading no longer shows the problem, and opens it again when a reading after that shows the problem is back:
 * the pipeline files a ticket once for a page and a problem, so it would not file the same one a second time.
 */
async function settleTickets(c: pg.PoolClient, now: Date): Promise<{ closed: number; reopened: number }> {
  const r = await one<{ closed: number; reopened: number }>(
    c,
    `with newest as (
       select distinct on (s.payload->>'url') s.payload->>'url' as url, s.payload->'meta'->'issues' as issues, s.observed_at
         from ov.signals s join ov.sources src on src.id = s.source_id and src.kind = 'legiit.render'
        where s.payload->'meta' ? 'issues' and s.payload->>'url' in (select url from ov.tickets where state in ('open', 'resolved') and dedupe_key like '%:site_issue:%')
        order by s.payload->>'url', s.observed_at desc, s.id desc),
     closed as (
       update ov.tickets t set state = 'resolved', resolved_at = $1
         from newest n
        where t.state = 'open' and t.dedupe_key = t.kind || ':' || t.url || ':site_issue:' || t.kind and n.url = t.url and n.observed_at > t.created_at and not (n.issues ? t.kind)
        returning 1),
     reopened as (
       update ov.tickets t set state = 'open', resolved_at = null
         from newest n
        where t.state = 'resolved' and t.dedupe_key = t.kind || ':' || t.url || ':site_issue:' || t.kind and n.url = t.url and n.observed_at > t.resolved_at and n.issues ? t.kind
        returning 1)
     select (select count(*) from closed)::int as closed, (select count(*) from reopened)::int as reopened`,
    [now],
  );
  // An alarm about missing visits is over once visits arrived after it, and one about a page once that page opens again
  // (D-110): both were filed once and nothing ever closed them.
  const over = await c.query(
    `update ov.tickets t set state = 'resolved', resolved_at = $1
      where t.state = 'open' and (
        (t.kind = 'tracking_loss' and exists (select 1 from ov.events_raw e where e.received_at > greatest(t.created_at, coalesce((select max(f.created_at) from ov.findings f where f.kind = 'tracking_loss'), t.created_at))))
        or (t.kind = 'destination_failing' and exists (select 1 from ov.destinations d where d.url = t.url and d.status = 'healthy' and d.last_rendered_at > t.created_at)))`,
    [now],
  );
  return { closed: (r?.closed ?? 0) + (over.rowCount ?? 0), reopened: r?.reopened ?? 0 };
}

// --- New articles the team posts --------------------------------------------------------------------------------------

const wordsOf = (s: string) => new Set(s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2));

/** The blog post a written article became, found by its title: nearly the same words, posted after it was written. */
async function liveArticle(c: pg.PoolClient, workOrderId: string): Promise<{ url: string } | null> {
  const a = await one<{ title: string | null; created_at: Date }>(
    c,
    `select w.created_at, (select v.content->>'title' from ov.asset_versions v join ov.assets s on s.id = v.asset_id where s.work_order_id = w.id order by v.created_at desc, v.id desc limit 1) as title from ov.work_orders w where w.id = $1`,
    [workOrderId],
  );
  const mine = wordsOf(a?.title ?? "");
  if (!a || !mine.size) return null;
  const posts = await all<{ url: string; title: string }>(
    c,
    `select distinct on (s.payload->>'url') s.payload->>'url' as url, s.payload->>'text' as title from ov.signals s join ov.sources src on src.id = s.source_id and src.kind = 'blog.inventory'
      where s.payload->>'kind' = 'post' and s.payload->'meta'->>'published' >= $1 order by s.payload->>'url', s.observed_at desc`,
    [new Date(new Date(a.created_at).getTime() - 86_400_000).toISOString()],
  );
  return posts.find((p) => {
    const theirs = wordsOf(p.title ?? "");
    const shared = [...mine].filter((w) => theirs.has(w)).length;
    return shared / Math.max(1, new Set([...mine, ...theirs]).size) >= 0.7;
  }) ?? null;
}

/**
 * One assignment per article Overvoid wrote for the blog, which people run (D-110). Without it a finished article stayed
 * a private draft nobody was told about. It closes by itself once the article is on the blog. A campaign's articles wait
 * for the campaign's own decision; one a person turned down is no longer a draft.
 */
async function articleTasks(c: pg.PoolClient, evidenceClass: EvidenceClass): Promise<TeamTaskInput[]> {
  const rows = await all<{ id: string; title: string | null; angle: string | null; summary: string | null; quote: string | null; impressions: string | null }>(
    c,
    `select w.id, w.angle, v.content->>'title' as title, f.summary, f.quote, f.meta->>'impressions' as impressions
       from ov.work_orders w
       join ov.opportunities o on o.id = w.opportunity_id
       join lateral (select v.content from ov.asset_versions v join ov.assets s on s.id = v.asset_id where s.work_order_id = w.id order by v.created_at desc, v.id desc limit 1) v on true
       left join lateral (select summary, quote, meta from ov.findings where id = any(o.finding_ids) order by evidence_strength desc limit 1) f on true
      where w.preview and w.state = 'preview' and w.channel = 'legiit_blog' and w.form = 'article' and coalesce(w.meta->>'campaignPiece', '') <> 'true'
      order by w.created_at, w.id`,
  );
  const out: TeamTaskInput[] = [];
  for (const r of rows) {
    if (!r.title || (await liveArticle(c, r.id))) continue;
    const seenBy = Number(r.impressions ?? 0) || null;
    out.push({
      key: `article:${r.id}`,
      title: clip(`Post this article on the Legiit blog: ${r.title}`, 200),
      department: "writer",
      value: seenBy,
      valueBasis: seenBy ? `${num(seenBy)} searches a month showed Legiit too far down for this subject` : "A buyer question Legiit's blog does not answer yet",
      body: {
        problem: "Overvoid wrote this article. Your team runs the blog, so someone has to post it.",
        evidence: [...(r.summary ? [{ text: clip(r.summary, 300) }] : []), ...(r.quote ? [{ text: clip(r.quote, 300) }] : [])],
        importance: "People search for this and do not find Legiit. Nobody can visit the article until it is on the blog.",
        instructions: ["Open the article in Overvoid and copy it.", "Read it and change what you like. Keep the title close to this one, so Overvoid can find it.", "Post it on the Legiit blog as you normally do."],
        urls: [{ label: "The article, ready to copy", url: `/work/${r.id}` }],
        expected: "The article is live on legiit.com/blog.",
        criteria: ["The article opens on legiit.com/blog."],
        unlocks: "Overvoid finds it on the blog, posts about it where it may, adds it to the next newsletter and counts its visits.",
        meanwhile: "Overvoid keeps writing the next articles.",
      },
      source: { kind: "article", ref: r.id },
      verify: { kind: "article", workOrderId: r.id },
      evidenceClass,
    });
  }
  return out;
}

/** As many articles as one run works through; the rest follow at the next. */
const LINKS_PER_RUN = 60;

/**
 * Ready-made links for published articles that link to no Legiit page (D-122): one assignment for the whole list, which
 * is a page of its own (src/web/dashboard/links.ts). The links are worked out once per article from the text the blog
 * reading stored and kept with the article's proposal, so an article leaves the list when that proposal closes, which
 * it does once the blog shows a link.
 */
async function linkTasks(c: pg.PoolClient, evidenceClass: EvidenceClass): Promise<TeamTaskInput[]> {
  const todo = await all<{ id: string; body: string | null }>(
    c,
    `select o.id, (select f.meta->>'body' from ov.findings f where f.id = any(o.finding_ids) and f.kind = 'no_internal_links' order by f.observed_at desc limit 1) as body
       from ov.opportunities o where o.state in ('detected', 'scored') and o.work_kind = 'modify_published' and o.meta->'reasons' ? 'no_internal_links' and not (o.meta ? 'linkEdits') order by o.id limit $1`,
    [LINKS_PER_RUN],
  );
  if (todo.length) {
    const healthy = new Set((await all(c, `select url from ov.destinations where status = 'healthy' and destination_class = 'buyer'`)).map((r) => String(r.url)));
    for (const t of healthy.size ? todo : []) await c.query(`update ov.opportunities set meta = meta || $2 where id = $1`, [t.id, JSON.stringify({ linkEdits: linkEdits(t.body ?? "", healthy) })]);
  }
  const { total, links } = await readyLinks(c, 0);
  if (!total) return [];
  return [
    {
      key: "links:all",
      title: `Add the ready-made links to ${count(total, "blog article")}`,
      department: "writer",
      value: null,
      valueBasis: `${count(links, "link")} from articles people already read to pages where they can order`,
      body: {
        problem: `${count(total, "published article")} on the Legiit blog ${total === 1 ? "links" : "link"} to no Legiit page, so a reader has nowhere to go.`,
        evidence: [{ text: "Overvoid read each article and found the exact sentence, the words to link and the page they should open." }],
        importance: "These articles already have readers. A link is what brings a reader to a page where they can order.",
        instructions: ["Open the list.", "In each article, find the sentence, select the words shown and link them to the page shown. The wording stays as it is.", "Save the article. It leaves the list by itself once Overvoid reads the blog again."],
        urls: [{ label: "The list, ready to copy", url: "/content/links" }],
        expected: "Every article on the list links to the pages shown.",
        criteria: ["The list is empty."],
        unlocks: "Readers of these articles can reach the services they are reading about.",
        meanwhile: "Overvoid adds new articles to the list as it finds them.",
      },
      source: { kind: "links", ref: "all" },
      verify: { kind: "links" },
      evidenceClass,
    },
  ];
}

// --- The blog backlog: editorial briefs for the most valuable prepared improvements ----------------------------------

type Search = { impressions: number; clicks: number; position: number | null; readAt: string; engines: Array<{ name: string; impressions: number; clicks: number; position: number | null }>; queries: Array<{ query: string; impressions: number; clicks: number; position: number | null }> };

/** What the latest search reading of each article shows, per engine and in total. An article with no reading is absent. */
async function searchReadings(c: pg.PoolClient, urls: string[]): Promise<Map<string, Search>> {
  const out = new Map<string, Search>();
  if (!urls.length) return out;
  const rows = await all<{ url: string; kind: string; query: string; impressions: string | null; clicks: string | null; position: string | null; observed_at: Date }>(
    c,
    `select url, kind, query, impressions, clicks, position, observed_at from (
       select s.payload->>'url' as url, src.kind, coalesce(s.payload->'meta'->>'query', '') as query,
              nullif(s.payload->'metrics'->>'impressions', '')::numeric as impressions, nullif(s.payload->'metrics'->>'clicks', '')::numeric as clicks, nullif(s.payload->'metrics'->>'position', '')::numeric as position,
              s.observed_at, rank() over (partition by s.source_id, s.payload->>'url' order by s.observed_at desc) as r
         from ov.signals s join ov.sources src on src.id = s.source_id
        where src.kind in ('gsc.pages', 'bing.queries') and s.payload->>'url' = any($1::text[]) and s.payload->'metrics' ? 'impressions') x
      where r = 1`,
    [urls],
  );
  for (const r of rows) {
    const s = out.get(r.url) ?? { impressions: 0, clicks: 0, position: null, readAt: new Date(r.observed_at).toISOString(), engines: [], queries: [] };
    const name = r.kind === "gsc.pages" ? "Google" : "Bing";
    const e = s.engines.find((x) => x.name === name) ?? s.engines[s.engines.push({ name, impressions: 0, clicks: 0, position: null }) - 1]!;
    const i = Number(r.impressions ?? 0);
    const k = Number(r.clicks ?? 0);
    const p = r.position === null ? null : Number(r.position);
    // Position is averaged by impressions, as the search consoles do.
    e.position = p === null ? e.position : ((e.position ?? 0) * e.impressions + p * i) / Math.max(1, e.impressions + i);
    e.impressions += i;
    e.clicks += k;
    s.impressions += i;
    s.clicks += k;
    if (r.query) s.queries.push({ query: r.query, impressions: i, clicks: k, position: p });
    if (new Date(r.observed_at).toISOString() > s.readAt) s.readAt = new Date(r.observed_at).toISOString();
    out.set(r.url, s);
  }
  for (const s of out.values()) {
    s.queries.sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks);
    const google = s.engines.find((e) => e.name === "Google") ?? s.engines[0];
    s.position = google?.position ?? null;
  }
  return out;
}

const REASON: Record<string, { step: (f: { summary: string; quote: string; meta: Record<string, any> }, title: string) => string; done: string; still: string; checkable: boolean }> = {
  dated_title: {
    step: (_f, title) => `The title presents an old year as current ("${title}"). Bring the article up to date first: prices, tools, steps and screenshots. Then change the year in the title. Keep the article's address as it is.`,
    done: "The title and the article read as current for this year.",
    still: "the title presents an old year as current",
    checkable: true,
  },
  no_internal_links: {
    step: () => "The article links to no Legiit page. Where it names a kind of service a reader could order, link the matching category or service on legiit.com. Link only pages for buyers, never a page that invites people to sell on Legiit.",
    done: "The article links to at least one Legiit page a buyer can order from.",
    still: "the article links to no Legiit page",
    checkable: true,
  },
  low_ctr: {
    step: (f) => `People see it in search and rarely open it (${seen("low_ctr", f.quote)}) Rewrite the title and the description so they answer the searches listed under evidence. Promise only what the article delivers.`,
    done: "The title and the description answer the searches the article appears for.",
    still: "few searchers open it",
    checkable: false,
  },
  page_losing_clicks: {
    step: (f) => `It lost visits from search (${seen("page_losing_clicks", f.quote)}) Look at what ranks now for the searches listed under evidence, and bring the sections that fall short up to that standard.`,
    done: "The article is as useful as what now ranks for its searches.",
    still: "it lost search clicks",
    checkable: false,
  },
  refresh_candidate: {
    step: (f) => `Editorial planning flagged it for a refresh: ${clip(f.summary, 240)}.`,
    done: "The article covers the topic as it stands today.",
    still: "it is flagged for a refresh",
    checkable: false,
  },
  ai_wrong_fact: {
    step: (f) => `AI assistants state a wrong fact this article should settle${f.meta?.key ? ` (${String(f.meta.key).replace(/[._]/g, " ")})` : ""}: ${f.meta?.stated ? `they say "${clip(String(f.meta.stated), 120)}"` : clip(f.summary, 200)}${f.meta?.verified ? `; Legiit's record says "${clip(String(f.meta.verified), 120)}"` : ""}. State the right fact plainly in the article.`,
    done: "The article states the fact plainly.",
    still: "it does not state the fact",
    checkable: false,
  },
};

async function editorialBriefs(c: pg.PoolClient, b: Blockers, existing: Existing[], evidenceClass: EvidenceClass): Promise<TeamTaskInput[]> {
  // The backlog: improvements to published blog articles that wait for the blog (nothing Overvoid can change itself).
  const backlog = b.groups.filter((g) => g.integration === "blog").flatMap((g) => g.pieces).filter((p) => isBlogPage(p.url));
  if (!backlog.length) return [];
  const search = await searchReadings(c, backlog.map((p) => p.url!));
  const ranked = [...backlog].sort((x, y) => {
    const a = search.get(x.url!);
    const z = search.get(y.url!);
    return (z?.impressions ?? -1) - (a?.impressions ?? -1) || (z?.clicks ?? -1) - (a?.clicks ?? -1) || (y.score ?? -1) - (x.score ?? -1) || x.since.localeCompare(y.since) || x.id.localeCompare(y.id);
  });
  // A proposal gets one brief. Briefs already open stay; the most valuable of the rest fill the places that are free.
  const briefOf = new Map(existing.filter((t) => t.source.kind === "editorial_brief").map((t) => [String(t.source.ref), t] as const));
  const withdrawn = (t: Existing) => t.state === "dismissed" && t.verification?.withdrawn === true;
  const open = ranked.filter((p) => ["open", "assigned"].includes(briefOf.get(p.id)?.state ?? ""));
  const fresh = ranked.filter((p) => !briefOf.has(p.id) || withdrawn(briefOf.get(p.id)!)).slice(0, Math.max(0, BRIEFS_AT_ONCE - open.length));
  const chosen = [...open, ...fresh];
  if (!chosen.length) return [];
  const rows = await all<{ id: string; finding_ids: string[]; meta: Record<string, any> | null }>(c, `select id, finding_ids, meta from ov.opportunities where id = any($1::uuid[])`, [chosen.map((p) => p.id)]);
  const findings = await all<{ id: string; kind: string; summary: string; quote: string | null; meta: Record<string, any> | null }>(c, `select id, kind, summary, quote, meta from ov.findings where id = any($1::uuid[]) order by evidence_strength desc, observed_at, id`, [rows.flatMap((r) => r.finding_ids ?? [])]);
  const more = backlog.length - chosen.length;
  const measured = backlog.filter((p) => search.has(p.url!)).length;
  return chosen.map((p) => {
    const row = rows.find((r) => r.id === p.id);
    const mine = findings.filter((f) => (row?.finding_ids ?? []).includes(f.id));
    const reasons = [...new Set(mine.map((f) => f.kind))];
    const title = String(row?.meta?.before?.title ?? mine.map((f) => f.meta?.title).find(Boolean) ?? pathOf(p.url!));
    const s = search.get(p.url!) ?? null;
    const place = ranked.indexOf(p) + 1;
    const steps = reasons.map((k) => {
      const f = mine.find((x) => x.kind === k)!;
      return REASON[k]?.step({ summary: f.summary, quote: String(f.quote ?? ""), meta: f.meta ?? {} }, title) ?? `${clip(f.summary, 300)}.`;
    });
    const checkable = reasons.filter((k) => REASON[k]?.checkable);
    return {
      key: `brief:${p.id}`,
      title: clip(`Editorial brief: ${title}`, 200),
      department: "writer" as const,
      value: s ? s.impressions : null,
      valueBasis: clip(
        `${s ? `${num(s.impressions)} search impressions and ${num(s.clicks)} clicks in the latest reading` : "No search reading for this article yet, so its reach is unknown"}. Number ${place} of ${count(backlog.length, "prepared improvement")}, ranked by search impressions, then clicks${measured < backlog.length ? `; ${count(backlog.length - measured, "article")} with no search reading ${backlog.length - measured === 1 ? "comes" : "come"} last` : ""}.`,
        400,
      ),
      body: {
        problem: `This published article can do more for Legiit: ${list(reasons.map((k) => REASON[k]?.still ?? k.replace(/_/g, " ")))}. Overvoid prepared the improvement and cannot make it, because the Legiit blog cannot be published to yet.`,
        evidence: [
          ...(s
            ? [
                ...s.engines.map((e) => ({ text: `${e.name}, latest reading (${s.readAt.slice(0, 10)}): ${num(e.impressions)} searchers saw it, ${num(e.clicks)} opened it${e.position === null ? "" : `, average position ${e.position.toFixed(1)}`}.` })),
                ...s.queries.slice(0, 5).map((q) => ({ text: `Search "${clip(q.query, 80)}": seen ${num(q.impressions)} times, opened ${num(q.clicks)}${q.position === null ? "" : `, position ${q.position.toFixed(1)}`}.` })),
              ]
            : [{ text: "No search reading for this article yet: how many searchers see it is unknown." }]),
          ...mine.slice(0, 6).map((f) => ({ text: `${clip(f.summary, 240)}${/[.!?]$/.test(f.summary) ? "" : "."}`, url: p.url })),
        ],
        importance: s
          ? `${num(s.impressions)} searchers saw this article in the latest reading and ${num(s.clicks)} opened it. It is number ${place} of the ${count(backlog.length, "article")} with a prepared improvement, ranked by how many searchers see each one.`
          : `It has a prepared improvement, but no search reading yet. It ranks after the articles whose reach is known.`,
        instructions: [...steps, "Make the changes in the blog's own editor, as you normally publish. Keep the address of the article unchanged.", "Mark this task done. Overvoid reads the article again and checks what it can read on the page."],
        urls: [
          { label: "The article", url: p.url! },
          { label: "The proposal and its evidence, in Overvoid", url: p.href },
        ],
        expected: list(reasons.map((k) => REASON[k]?.done).filter((x): x is string => !!x)) || "The article is improved as the brief describes.",
        criteria: reasons.map((k) => REASON[k]?.done ?? `${cap(k.replace(/_/g, " "))} is dealt with.`),
        unlocks: "When Overvoid reads the article again, it drops every reason that no longer holds and closes its own proposal, so nothing is changed twice.",
        meanwhile: `${more > 0 ? `${count(more, "more improvement")} ${more === 1 ? "is" : "are"} prepared and ${more === 1 ? "stays" : "stay"} in the backlog. ` : ""}Overvoid keeps at most ${BRIEFS_AT_ONCE} briefs open at a time, a starting assumption until it has a record of how many the team finishes. When one is finished or dismissed, the next most valuable article gets its brief.`,
      },
      source: { kind: "editorial_brief", ref: p.id, url: p.url },
      verify: checkable.length ? { kind: "page", url: p.url, opportunityId: p.id, reasons: checkable } : { kind: "none" },
      evidenceClass,
    };
  });
}

// --- Tracking gaps: what Legiit's own Matomo does not record yet -----------------------------------------------------

/**
 * One assignment for a developer per gap in the Matomo Legiit already runs (src/measurement/matomo-gaps.ts states
 * each gap, its steps and how to tell it is fixed, from Overvoid's own check and latest reading). Every fix is made in
 * that Matomo or with its tracking code already on Legiit's pages: no second script, account or property.
 */
async function measurementTasks(c: pg.PoolClient, evidenceClass: EvidenceClass): Promise<TeamTaskInput[]> {
  return (await matomoGaps(c)).map((g) => ({
    key: `measurement:${g.code}`,
    title: clip(g.title, 200),
    department: "developer" as const,
    value: null,
    valueBasis: "Not ranked by a figure: it decides what Overvoid can measure, not which prepared piece goes out.",
    body: {
      problem: g.why,
      evidence: [{ text: "Found by Overvoid's own check and latest reading of Legiit's Matomo. The Results screen states the same finding.", url: "/results#missing" }],
      importance: "Until it is fixed Overvoid reports this as unknown and cannot learn from it. It never fills a gap in measurement with a guess, and it never counts Legiit's existing traffic or sales as its own.",
      instructions: g.instructions,
      urls: [
        { label: "Matomo in Overvoid, with Check now", url: "/accounts/matomo" },
        { label: "Results: what is measured and what is not", url: "/results#missing" },
      ],
      expected: "Legiit's Matomo records it, and the gap is gone from the Results screen.",
      criteria: [g.verify],
      unlocks: "The Results screen and Overvoid's learning use the measurement from then on. Nothing already recorded is rewritten.",
      meanwhile: "Overvoid keeps reading what Matomo does record, shows the rest as unknown, and keeps its other tracking sources for what Matomo cannot attribute.",
    },
    source: { kind: "measurement_gap", ref: g.code },
    verify: { kind: "measurement_gap", code: g.code },
    evidenceClass,
  }));
}

// --- Checking a task -------------------------------------------------------------------------------------------------

/** Runs a task's own check. Null when only a person can tell. `since` is when the task was marked done, where it was. */
async function check(c: pg.PoolClient, views: IntegrationView[], verify: Record<string, any>, since: Date | null): Promise<Check | null> {
  if (verify.kind === "integration") {
    const v = views.find((x) => x.spec.id === verify.integration);
    if (!v) return null;
    const ok = ["connected", "active", "limited"].includes(v.status);
    return { ok, detail: ok ? `${v.spec.title} is connected in Overvoid. ${v.summary}` : `Not yet. ${v.spec.title}: ${v.summary}` };
  }
  if (verify.kind === "grant") {
    const v = views.find((x) => x.capabilities.some((k) => k.id === verify.operation));
    if (!v) return null;
    const what = operationName(String(verify.operation));
    const on = v.accounts.filter((a) => a.identity === verify.identity && a.grant?.operations.includes(String(verify.operation)));
    if (!on.length) return { ok: false, detail: `Not yet. No ${verify.identity === "chris_personal" ? "account of yours" : "account"} on ${v.spec.title} is allowed to: ${what.replace(/^./, (ch) => ch.toLowerCase())}.` };
    const works = v.capabilities.find((k) => k.id === verify.operation)?.state === "ready";
    return { ok: true, detail: `"${what}" is allowed on ${list(on.map((a) => `"${a.name}"`))}. ${works ? "Overvoid has confirmed that it works." : "Overvoid's own check of it is still running."}` };
  }
  if (verify.kind === "links") {
    const { total } = await readyLinks(c, 0);
    return total ? { ok: false, pending: true, detail: `${count(total, "article")} still ${total === 1 ? "has" : "have"} no link as far as Overvoid can read. It reads the blog every hour.` } : { ok: true, detail: "The list is empty: no ready-made link is waiting." };
  }
  if (verify.kind === "article") {
    const live = await liveArticle(c, String(verify.workOrderId));
    if (!live) return { ok: false, pending: true, detail: "Not on the blog yet as far as Overvoid can read. It looks at the blog every hour and finds the article by its title." };
    const visits = Number((await one<{ n: number }>(c, `select count(*)::int as n from ov.visits where counted and split_part(split_part(landing_url, '?', 1), '#', 1) = $1`, [live.url]))?.n ?? 0);
    return { ok: true, detail: `Live at ${live.url}. ${visits ? `${count(visits, "visit")} so far.` : "Visits are counted from now on."} Overvoid promotes it on the accounts it may post from.` };
  }
  if (verify.kind === "measurement_gap") {
    const st = await matomoState(c);
    if (!st.connected) return null;
    const latest = [st.check?.at, st.facts?.readAt].filter((x): x is string => !!x).sort().at(-1) ?? null;
    if (since && (!latest || new Date(latest) <= since)) return { ok: false, pending: true, detail: "Not checked yet. Overvoid has not read Matomo again since the task was marked done. Check now on the Matomo card in Accounts reads it at once." };
    const still = (await matomoGaps(c)).find((g) => g.code === verify.code);
    return still ? { ok: false, detail: `Not yet. Overvoid's latest reading of Matomo still finds this: ${still.title.replace(/^./, (ch) => ch.toLowerCase())}.` } : { ok: true, detail: "Overvoid read Matomo again and no longer finds this." };
  }
  if (verify.kind === "tickets") {
    const open = await all<{ url: string; reread: boolean }>(
      c,
      `select t.url, exists (select 1 from ov.signals s join ov.sources src on src.id = s.source_id and src.kind = 'legiit.render'
                              where s.payload->>'url' = t.url and s.payload->'meta' ? 'issues' and s.observed_at > coalesce($2::timestamptz, t.created_at)) as reread
         from ov.tickets t where t.state = 'open' and t.kind = $1 order by t.created_at, t.url`,
      [String(verify.ticketKind), since],
    );
    if (!open.length) return { ok: true, detail: "Overvoid opened these pages again. None shows the problem any more." };
    // A page read again since then that is still open still shows the problem (settleTickets closes the fixed ones).
    const still = open.filter((x) => x.reread);
    if (still.length) return { ok: false, detail: `Not yet. ${count(still.length, "page")} still ${still.length === 1 ? "shows" : "show"} the problem after Overvoid opened ${still.length === 1 ? "it" : "them"} again, for example ${pathOf(still[0]!.url)}.` };
    return { ok: false, pending: true, detail: `Not checked yet. Overvoid has not opened ${open.length === 1 ? "this page" : `these ${num(open.length)} pages`} again since the task was marked done.` };
  }
  if (verify.kind === "page" && verify.opportunityId) {
    const o = await one<{ state: string; decision: Record<string, any> | null; meta: Record<string, any> | null }>(c, `select state, decision, meta from ov.opportunities where id = $1`, [String(verify.opportunityId)]);
    if (!o) return null;
    if (o.state !== "detected" && o.state !== "scored") return String(o.decision?.reason ?? "").startsWith("closed") ? { ok: true, detail: "Overvoid read the article again and found nothing left to change." } : null;
    const read = await one<{ at: Date | null }>(c, `select max(observed_at) as at from ov.signals where payload->>'url' = $1 and payload->'meta' ? 'internalLinks'`, [String(verify.url)]);
    if (!read?.at || (since && new Date(read.at) <= since)) return { ok: false, pending: true, detail: "Not checked yet. Overvoid has not read the article again since the task was marked done." };
    const now = new Set<string>(Array.isArray(o.meta?.reasons) ? o.meta.reasons : o.meta?.reason ? [String(o.meta.reason)] : []);
    const left = (Array.isArray(verify.reasons) ? (verify.reasons as string[]) : []).filter((k) => now.has(k));
    if (left.length) return { ok: false, detail: `Not yet. Overvoid's latest read of the article still finds: ${list(left.map((k) => REASON[k]?.still ?? k.replace(/_/g, " ")))}.` };
    return { ok: true, detail: "Overvoid read the article again. What it can read on the page is done. Whether the article wins more search clicks shows in search data over the coming weeks." };
  }
  return null;
}

// --- The job -----------------------------------------------------------------------------------------------------------

export interface TeamTasksResult {
  /** Tasks that should be open now, from the records. */
  current: number;
  created: number;
  /** Tasks closed because the need went away: checked, or withdrawn. */
  closed: number;
  /** Tasks marked done that a check confirmed. */
  verified: number;
  ticketsClosed: number;
  /** Tickets opened again because a later reading shows the problem is back on the page. */
  ticketsReopened: number;
}

export async function syncTeamTasks(c: pg.PoolClient, now: Date, o: { env: Record<string, string | undefined>; evidenceClass: EvidenceClass }): Promise<TeamTasksResult> {
  const settled = await settleTickets(c, now);
  const views = integrationViews(await integrationFacts(c, o.env, []));
  const b = await blockers(c, now, views);
  const existing = await all<Existing>(c, `select id, key, state, source, verify, verification, completed_at from ov.team_tasks where source->>'kind' = any($1::text[]) order by created_at, id`, [MINE]);
  const wanted: Wanted[] = [...blockerTasks(b, o.evidenceClass), ...(await ticketTasks(c, existing, o.evidenceClass, now)), ...(await articleTasks(c, o.evidenceClass)), ...(await linkTasks(c, o.evidenceClass)), ...(await editorialBriefs(c, b, existing, o.evidenceClass)), ...(await measurementTasks(c, o.evidenceClass))];

  // The newest task for each need. One that Overvoid closed itself (checked, or withdrawn) is finished business: the
  // same need coming back is a new task. One a person finished or dismissed keeps its key, so it is never asked twice.
  const newest = new Map<string, Existing>();
  for (const t of existing) if (!newest.has(baseKey(t.key)) || generation(t.key) > generation(newest.get(baseKey(t.key))!.key)) newest.set(baseKey(t.key), t);
  let created = 0;
  const kept = new Set<string>();
  for (const { renew, ...t } of wanted) {
    const had = newest.get(t.key);
    const closedByOvervoid = !!had && (had.state === "verified" || (had.state === "dismissed" && had.verification?.withdrawn === true));
    const next = closedByOvervoid || (!!had && !!renew && had.state === "done");
    const key = had ? (next ? `${t.key}#${generation(had.key) + 1}` : had.key) : t.key;
    kept.add(key);
    if ((await upsertTeamTask(c, { ...t, key }, now)).created) created++;
  }

  // A need that went away closes its task: as checked where its own check passes, as withdrawn otherwise.
  let closed = 0;
  for (const t of existing) {
    if (kept.has(t.key) || (t.state !== "open" && t.state !== "assigned")) continue;
    const found = await check(c, views, t.verify ?? {}, null);
    const done = !!found?.ok;
    const verification: Verification = done ? { at: now.toISOString(), ok: true, detail: found!.detail } : { at: now.toISOString(), ok: false, withdrawn: true, detail: "Withdrawn by Overvoid: nothing waits for this any more." };
    const r = await c.query(`update ov.team_tasks set state = $2, verification = $3, completed_at = $4, updated_at = $4 where id = $1 and state in ('open', 'assigned')`, [t.id, done ? "verified" : "dismissed", JSON.stringify(verification), now]);
    closed += r.rowCount ?? 0;
  }

  // Tasks a person marked done, whoever wrote them: checked where Overvoid can check, and the result recorded.
  let verified = 0;
  const done = await all<Existing>(c, `select id, key, state, source, verify, verification, completed_at from ov.team_tasks where state = 'done' and coalesce(verify->>'kind', 'none') <> 'none' order by completed_at, id`);
  for (const t of done) {
    const found = await check(c, views, t.verify, t.completed_at ? new Date(t.completed_at) : null);
    if (!found) continue;
    // The same answer is recorded once for each time the task was marked done, not once an hour.
    const recorded = t.verification?.ok === false && t.verification.detail === found.detail && !!t.verification.at && (!t.completed_at || new Date(t.verification.at) >= new Date(t.completed_at));
    if (!found.ok && recorded) continue;
    await recordVerification(c, t.id, found, now);
    if (found.ok) verified++;
  }
  return { current: wanted.length, created, closed, verified, ticketsClosed: settled.closed, ticketsReopened: settled.reopened };
}

export const teamTasksHandler: Handler = async (ctx) => {
  const result = await ctx.tx("ov_app", (c) => syncTeamTasks(c, ctx.now, { env: (ctx.deps.settings ?? process.env) as Record<string, string | undefined>, evidenceClass: evidenceClassOfEnv(ctx.deps.env.name) }));
  return { kind: "done", result: { ...result } };
};
