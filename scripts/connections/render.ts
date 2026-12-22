/**
 * docs/OWNER-CONNECTIONS.md: the ordered, one-time connection checklist for a person who does not write code (brief
 * section 10). Rendered from the code it describes: the sign-ins, scopes, redirect paths and refresh behaviour from
 * src/connections/catalog.ts, the operations a grant can name from the provider adapters, and each operation's
 * platform rules with their sources. Only the order, the console names and the plain-language notes are written here.
 * `pnpm coverage:manifest` writes it and `--check` fails CI when it is stale; rendering fails when a sign-in, a key
 * or a setting the code knows is missing from the steps, or a step names a setting .env.example does not list.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_KEY_PROVIDERS, APP_KEYS, PRODUCT_CHANNEL, SIGN_INS, SIGN_IN_IDS, UNVERIFIED, type SignInId } from "../../src/connections/catalog";
import { ADAPTERS } from "../../src/providers/registry";
import type { OperationSpec } from "../../src/providers/types";

const ROOT = join(import.meta.dirname, "..", "..");
const DASH = "Dashboard → **Accounts, permissions and connections**";

interface Step {
  title: string;
  /** In the minimum launch set (brief section 1: an authorized target, one account with write access under a grant, a certified model, a way to verify). */
  minimum?: boolean;
  unlocks: string;
  /** Plain-language preparation at the provider, before anything is entered in Overvoid. */
  prepare?: string[];
  /** Host settings (names from .env.example) this step sets. */
  settings?: string[];
  signIns?: SignInId[];
  keys?: string[];
  appKeys?: string[];
  /** What to do, when it is not the generic sign-in or key flow. */
  todo?: string[];
  check?: string[];
}

const CONSOLE: Record<SignInId, string> = {
  google: "Google Cloud console (console.cloud.google.com): a project for Overvoid → APIs & Services → enable the YouTube Data API v3, YouTube Analytics API, Search Console API, Google Analytics Data API and Admin API, Gmail API and Google Ads API as needed → OAuth consent screen → Credentials → OAuth client ID of type Web application",
  meta: "Meta for Developers (developers.facebook.com/apps): a Business app with Facebook Login for Business → a configuration (its id is OV_OAUTH_META_CONFIG_ID) carrying the permissions listed below → the app switched to Live; everyone who connects holds a role on the app",
  threads: "Meta for Developers: an app with the Threads use case and the permissions listed below",
  x: "X developer console (developer.x.com): a project and app → User authentication settings → OAuth 2.0, type Web App (confidential client), read and write → API access on the billing Chris sets up at X",
  linkedin: "LinkedIn Developers (linkedin.com/developers/apps): an app verified by the Legiit company page → request the Community Management API (and the Advertising API for ads reads)",
  tiktok: "TikTok for Developers (developers.tiktok.com): an app with Login Kit and the Content Posting API",
  pinterest: "Pinterest Developers (developers.pinterest.com/apps): an app → Standard access",
  microsoft: "Microsoft Entra admin center (entra.microsoft.com): an app registration with a Web redirect URI → a client secret; and a Microsoft Advertising developer token (Microsoft Advertising → Developer Portal)",
};

const STEPS: Step[] = [
  {
    title: "Deploy, and sign in as the owner",
    minimum: true,
    unlocks: "the dashboard, the scheduler pulse and the independent monitor on the one target Chris authorized. Nothing is published: deployment, credentials and reachability grant no publishing rights (OD-28).",
    prepare: [
      "Chris authorizes one isolated target: a Vercel project and a Supabase project used for nothing else (README → Deploy).",
      "Supabase dashboard → Authentication → URL Configuration: Site URL is the app's address (OV_PUBLIC_URL) and the redirect URLs include `<OV_PUBLIC_URL>/auth/callback`. The second sign-in step uses Supabase's authenticator-app (TOTP) factor; it must not be switched off in the project.",
    ],
    settings: ["OV_AUTHORIZED_TARGET", "OV_DEPLOY_DATABASE_URL", "OV_DATABASE_URL", "VERCEL_TOKEN", "OV_PUBLIC_URL", "OV_OWNER_EMAIL", "OV_AUTH", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "OV_STATE_SECRET"],
    todo: [
      "The deploy command (`pnpm overvoid:deploy --env production`, README → Deploy) sets these itself: it reaches Vercel and Supabase through connections that are already authorized, and generates the app's own credentials. Nothing is entered by hand and nothing is stored in GitHub.",
      "Open `<OV_PUBLIC_URL>/sign-in`, enter the owner's address and follow the emailed link. Only an address invited in Overvoid is ever sent a link; the owner is the first.",
      "Owner only: Dashboard → **People and roles** → invite staff with their roles (reviewer, instruction editor, purchase approver, operator, viewer). They sign in the same way.",
    ],
    check: ["The deploy's report shows `activation: done` and lists what is still pending.", "The dashboard opens; **Status** shows a recent pulse and a monitor check."],
  },
  {
    title: "A model provider",
    minimum: true,
    unlocks: "every capability that writes or judges: each acts live only after the private model gate certifies a model for it (plan section 9, item 13). One configured provider is enough.",
    settings: ["OV_MODEL_PROVIDER", "AI_GATEWAY_API_KEY", "OV_MODEL_CANDIDATES", "OV_MODEL_ALIASES", "OV_CMO_MODEL"],
    todo: [
      "On Vercel nothing is needed: the AI Gateway accepts the deployment's own identity, so no key is stored. A direct provider key is only for a provider the Gateway cannot serve.",
      "OV_MODEL_CANDIDATES lists the model ids Overvoid may use, all through the one configured provider: a list for every capability, or a list per capability (extract, classify, strategy, write, review, analyse) with a default. The gate tests every listed model; for each task Overvoid picks the least expensive certified model whose tier covers the work, and fails over among the listed models when one is unavailable. A model that is not listed is never used.",
      "OV_MODEL_ALIASES is optional: for a requested model id whose provider documents that it answers under another id, the served ids and the page that documents them. Without it, an answer reported under a different id is not used.",
      "Add each listed model's rates to config/cost-rates.json under `models` (`inPerMTokMinor` and `outPerMTokMinor`, cents per million tokens, with `source`, `readAt` and `applicability`). Without them its cost reads unknown, never zero, and it ranks after the priced models.",
      "OV_CMO_MODEL is the model behind **Ask the CMO** (an AI Gateway model id). Without it the chat is off and everything else runs.",
    ],
    check: [
      "The gate runs by itself after the deploy. **Status → Stages → Activated** names the capabilities with a certified model, or says it is waiting for one; a capability that failed stays out of live use while the others proceed.",
      "Without OV_MODEL_CANDIDATES the deploy report lists it as pending and **Needs attention** names each waiting capability with that deploy setting as the fix; the next deploy with it set lets the gate certify them.",
    ],
  },
  {
    title: "An alert destination",
    minimum: true,
    unlocks: "one alert per incident, posted straight from the database, so an outage is reported even when the scheduler and the dashboard are down.",
    settings: ["OV_ALERT_URL"],
    todo: ["Any address that accepts an HTTPS POST and reaches a person (a chat or paging service Chris already uses). For Slack: create an app with an incoming webhook (api.slack.com/apps?new_app=1) and copy its address. Add it in Vercel as described above. The app copies it to the independent monitor at its next pulse and sends one message, so its arrival is the check."],
    check: ["**Status → Alerts** says the last one was accepted."],
  },
  {
    title: "One account that can publish, granted",
    minimum: true,
    unlocks: "eligible original work on that account, with no further approval for routine posts (OD-13). Replies, changes to published content, speaking pitches and purchases still wait for their decisions.",
    todo: [
      "Pick one account from the steps below whose writes need only a connection and a grant (listed under **Ready with a connection and a grant**), connect it, bind it, and grant its operations.",
      "What that first channel needs besides its grant, and nothing more: a posting account needs nothing else, except X, which also needs the **X app-only bearer token** (X step) for the signed-out check that confirms each post. Cold outreach from a mailbox needs the sender identity, " + DASH + " → **Setup settings** → **Outreach sender identity** (name, postal address, reply address), and pages to pitch: the AI answer engines step with its model under **Setup settings** → **Answer-panel models** finds them by itself, or staff list pages under **Watched pages**.",
      "Optional, any time and in any order: every other account, the AI answer engines when outreach is not the first channel, and the staff lists (watched pages, podcast shows, event pages, listening queries). Discovery needs none of them to start: Legiit's public sitemap (no account) records Legiit's categories, and the listening queries and answer-panel questions come from those.",
      "Later accounts are added the same way, one grant each; widening is one more grant, never a redeploy.",
    ],
    check: [
      "**Per-operation status** shows each granted operation leave `needs connection` at the next pulse; the first post appears under **Activity** and becomes `verified` once a signed-out view confirms it.",
      "A missing setting holds only the work that needs it: **Needs attention** names the setting and where to set it, **Setup settings** marks it as waiting, and everything else runs. An X post checked without the app-only token shows under **Activity** as not delivered, with that reason.",
    ],
  },
  {
    title: "Google: YouTube, Search Console, Google Analytics, Gmail and Google Ads",
    unlocks: "uploads and packaging for Legiit's YouTube channel (and each of Chris's channels under his own grant), search and analytics data for measurement, outreach from a Gmail or Google Workspace mailbox, and Google Ads reporting and approved launches.",
    prepare: [
      "Publish the OAuth consent screen (publishing status \"In production\"). Google's OAuth documentation says an external app left in \"Testing\" gets refresh tokens that expire after seven days, which would disconnect every Google account weekly. A Google Workspace organisation can instead choose the Internal user type for its own accounts.",
      "Gmail's read scope is restricted: an external app needs Google's restricted-scope verification for it (rule below). Leave the gmail product unticked on Google's screen if outreach from that mailbox is not wanted yet.",
    ],
    signIns: ["google"],
    appKeys: ["app:youtube", "app:googleads"],
  },
  {
    title: "Bing Webmaster Tools and Clicky",
    unlocks: "Bing search data and Clicky visit data for measurement; neither publishes anything.",
    keys: ["bing", "clicky"],
  },
  {
    title: "Meta: Facebook Page, Instagram and Meta Ads",
    unlocks: "posts on the Facebook Page and the Instagram professional account, comment replies (held for review A), and Meta Ads reporting and approved launches.",
    signIns: ["meta"],
  },
  {
    title: "X",
    unlocks: "original posts, listening and replies to people who engaged first (held for review A), and X Ads reporting.",
    signIns: ["x"],
    appKeys: ["app:x"],
    todo: ["Paste the X app-only bearer token whenever X publishes: it is the signed-out check that a post is public. Without it each X post ends `unverified` with that reason, earns no delivery credit and is not retried."],
  },
  { title: "Threads", unlocks: "original posts, keyword listening and replies (held for review A).", signIns: ["threads"] },
  { title: "Bluesky", unlocks: "original posts, listening and replies to people who replied or mentioned the account first (held for review A).", keys: ["bluesky"] },
  { title: "The Legiit forum (Discourse)", unlocks: "new topics, and answers held for review A.", keys: ["discourse"] },
  {
    title: "Email: GetResponse or ActiveCampaign",
    unlocks: "newsletters and return campaigns to Legiit's own opted-in lists, with unsubscribes, bounces and complaints synced to suppression.",
    keys: ["getresponse", "activecampaign"],
    settings: ["OV_HOST_ACTIVECAMPAIGN"],
    todo: ["In the account's grant, record its audiences: which lists they are, what each is for (for example existing customers), and which one is Legiit's first-party record of existing sellers. Seller-only issues go only to that record and are skipped without it (OD-12)."],
  },
  {
    title: "LinkedIn company page and LinkedIn Ads",
    unlocks: "organization posts and comment replies once LinkedIn approves Community Management access, and ads reporting.",
    signIns: ["linkedin"],
  },
  { title: "TikTok", unlocks: "the account's video list; publishing follows TikTok's rules for the app (below).", signIns: ["tiktok"] },
  { title: "Pinterest and Pinterest Ads", unlocks: "boards and Pins as Pinterest's rules allow (below), and ads reporting.", signIns: ["pinterest"] },
  { title: "Microsoft Advertising", unlocks: "Microsoft Ads reporting; launches stay inactive until a total cap is confirmed on the platform.", signIns: ["microsoft"], appKeys: ["app:microsoftads"] },
  {
    title: "AI answer engines",
    unlocks: "the versioned question panel that checks how answer engines describe Legiit; results are labelled API observations, never rankings.",
    keys: ["ai_answers"],
    appKeys: ["ai:openai", "ai:anthropic", "ai:perplexity"],
    todo: [
      "Optional, and the way outreach finds pages nobody listed: the pages each engine cites or consults for the panel's buyer questions are read and qualified for outreach, podcast and speaking work.",
      "After pasting the key with the surface name (openai, anthropic or perplexity) as the account, binding and granting it: " + DASH + " → **Setup settings** → **Answer-panel models** → one line per surface, `surface = model id`, naming a model that answers with the engine's web search tool. Keys never go in this setting.",
    ],
    check: ["Until a surface has a model, **Needs attention** says its panel waits and **Setup settings** marks Answer-panel models as waiting; the panel asks at the next pulse after the model is saved."],
  },
  {
    title: "Legiit-side interfaces (after Legiit's developers deliver them)",
    unlocks: "blog publishing, the catalog feed (inventory-aware routing and the existing-seller record), push and on-site placements, and the Legiit-branded marketing host. Each follows a contract in docs/contracts and is a ticket in docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md.",
    keys: ["blog", "catalog", "placements", "site"],
    settings: ["OV_HOST_BLOG", "OV_HOST_CATALOG", "OV_HOST_PLACEMENTS", "OV_HOST_SITE", "OV_SITE_ORIGIN", "OV_EVENT_ORIGINS", "OV_SHORT_LINK_BASE"],
    todo: [
      "When Legiit's developers hand back an interface, set its host (OV_HOST_BLOG, OV_HOST_CATALOG, OV_HOST_PLACEMENTS) in Vercel as described above, then paste its token.",
      "The marketing site is served by Overvoid itself: once the DNS record exists, set OV_SITE_ORIGIN and paste a key of at least 32 random characters as the site key (the site API accepts exactly that key).",
      "The tracking tag: OV_EVENT_ORIGINS lists the exact Legiit origins allowed to send events.",
    ],
  },
];

const ensureSettings = (names: string[]) => {
  const example = readFileSync(join(ROOT, ".env.example"), "utf8");
  const listed = new Set([...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
  const missing = names.filter((n) => !listed.has(n));
  if (missing.length) throw new Error(`OWNER-CONNECTIONS names settings that .env.example does not list: ${missing.join(", ")}`);
};

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");

function opsByProvider(): Map<string, OperationSpec[]> {
  const m = new Map<string, OperationSpec[]>();
  for (const a of ADAPTERS) m.set(a.id, a.operations);
  return m;
}

/** Writes that need only a connection and a grant: allowed (with conditions) and no provider review named in their rule. */
/** The work that runs automatically within standing permissions (OD-13). */
const AUTOMATIC_KINDS = new Set<string>(["original", "newsletter", "return_campaign", "cold_outreach", "follow_up"]);

function readyWithGrant(op: OperationSpec): boolean {
  if (op.restriction.automated !== "allowed" && op.restriction.automated !== "allowed_with_conditions") return false;
  if (op.restriction.summary.startsWith("Legiit has no ") || op.provider === "site") return false;
  return !/\b(audit|App Review|review|approval|approved|Standard access|developer token|vetted|access level|Community Management)\b/i.test(op.restriction.summary);
}

function rules(ops: OperationSpec[]): string[] {
  const out: string[] = [];
  for (const o of ops) {
    const automated = o.restriction.automated.replace(/_/g, " ");
    out.push(`- **${o.id}** (${o.isRead ? "read" : "write"}; ${automated}): ${o.restriction.summary}${o.restriction.alternative ? ` Alternative: ${o.restriction.alternative}` : ""}`);
    for (const c of o.restriction.conditions) out.push(`  - ${c}`);
  }
  return out;
}

export function renderOwnerConnections(): string {
  const providers = opsByProvider();
  // Every sign-in, pasted key and application key the code offers is in exactly one step.
  const placed = { signIns: STEPS.flatMap((s) => s.signIns ?? []), keys: STEPS.flatMap((s) => s.keys ?? []), appKeys: STEPS.flatMap((s) => s.appKeys ?? []) };
  const want = { signIns: [...SIGN_IN_IDS], keys: Object.keys(API_KEY_PROVIDERS), appKeys: Object.entries(APP_KEYS).filter(([, k]) => !k.derivedFrom).map(([k]) => k) };
  for (const kind of ["signIns", "keys", "appKeys"] as const) {
    const missing = want[kind].filter((x) => !placed[kind].includes(x as never));
    const twice = placed[kind].filter((x, i, a) => a.indexOf(x) !== i);
    const unknown = placed[kind].filter((x) => !want[kind].includes(x as never));
    if (missing.length || twice.length || unknown.length) throw new Error(`OWNER-CONNECTIONS ${kind}: missing ${missing.join(", ") || "none"}; twice ${twice.join(", ") || "none"}; unknown ${unknown.join(", ") || "none"}`);
  }
  ensureSettings(STEPS.flatMap((s) => [...(s.settings ?? []), ...(s.signIns ?? []).flatMap((id) => envNames(id))]));

  // A provider is ready when it has writes that commit no money and every one of them needs only a connection and a grant.
  // Ready: the provider has writes for the work that runs without review (OD-13) and every one of them needs only the
  // connection and a grant. Replies and changes to published content wait for reviews A and B whatever the provider
  // allows, so their rules do not decide this list.
  const ready = ADAPTERS.filter((a) => {
    const writes = a.operations.filter((o) => !o.isRead && o.spendEffect === "none" && o.actionKinds.some((k) => AUTOMATIC_KINDS.has(k)));
    return writes.length > 0 && writes.every(readyWithGrant);
  }).map((a) => a.id).sort();
  const L: string[] = [
    "# Owner connections checklist",
    "",
    "Generated by `pnpm coverage:manifest` from the connection catalog (`src/connections/catalog.ts`), the provider adapters' operations and platform rules, and `.env.example`; do not edit by hand. `pnpm coverage:manifest --check` fails CI when it is stale, and rendering fails when the code offers a sign-in, key or setting that no step covers.",
    "",
    "This is for a person who does not write code. Do the **minimum launch set** first: after it, Overvoid runs on its own. Every later step adds one account or one source and can be done any time, in any order after the first four. No step needs a terminal.",
    "",
    "## Rules for every step",
    "",
    "- **Connecting grants nothing.** A connection lets Overvoid read and act for an account only after a person grants that account's operations on the dashboard. Credentials, reachability and deployment alone publish nothing (OD-28).",
    "- **One sign-in per account, not per specialist.** A provider sign-in covers every product and role that uses that account; nobody signs in separately for a writer, an analyst or a reviewer, and no step needs application code to be edited.",
    "- **Legiit and Chris personal are separate.** Each has its own sign-in and its own grant; only Chris (signed in as owner) connects or grants his personal accounts (OD-07). Superstar SEO is never connected: an account whose name says so is refused.",
    "- **Nothing is bought here.** If a provider needs a paid plan, access tier or credits for an operation, that is Chris's choice at the provider, outside Overvoid. Overvoid never signs up, upgrades, tops up or changes billing, and blocks an action that would (OD-26).",
    "- **No webhooks to register.** Replies, comments, mentions and results are read by polling each granted read operation. The only inbound address is `/api/events` for Legiit's tracking tag, which Legiit's developers install (handoff document).",
    "- **What every reply, edit, pitch and purchase still needs:** review A for replies and requested items, review B for changes to published content, Chris's approval for any pitch that proposes him (rule C), and a purchase approval for anything that commits money. No connection or grant changes that.",
    "",
    "### Where each value goes",
    "",
    "| Value | Where it goes | Who sees it |",
    "|---|---|---|",
    "| App-level settings (OAuth client ids and secrets, model key, alert address, owner address) | Vercel → the project → Settings → Environment Variables → Production, marked Sensitive; then Deployments → the current one → **Redeploy**. Or give it to whoever runs the deploy command, through a secure form, never in chat | Nobody after entry |",
    "| An account's sign-in tokens | Created when someone clicks **Connect** on the dashboard and approves at the provider; stored in the database vault | Nobody: tokens never reach the browser |",
    "| A pasted key or app password | " + DASH + " → **Connect an account** → **Paste a key**; stored in the database vault | Nobody after entry |",
    "",
    "### How to check any step",
    "",
    `${DASH}: the connection shows **connected**; the assets it found appear under **Found, not yet bound** until someone binds them; after the grant, **Per-operation status** shows each granted operation leave \`needs connection\` at the next pulse. A failing check shows its fix there, and an operation name the channel does not have shows as \`unsupported\` with the channel's real operations. **Needs attention** says what to do when a token expires or is revoked.`,
    "",
    "### Ready with a connection and a grant",
    "",
    `On these providers, the writes for work that runs without review (original posts and videos, newsletters, return campaigns, cold outreach and follow-ups) need no provider review or access tier beyond the connection (as read 2026-12-19; each rule is below its step): ${ready.join(", ")}. Every other provider waits for a provider approval, for Legiit engineering or for its rules to be verified, as its step says. Replies and changes to published content wait for reviews A and B on every provider.`,
    "",
  ];

  let n = 0;
  const section = (title: string) => L.push(`## ${title}`, "");
  section("Minimum launch set");
  for (const s of STEPS.filter((x) => x.minimum)) renderStep(s, ++n);
  section("Then, account by account");
  for (const s of STEPS.filter((x) => !x.minimum)) renderStep(s, ++n);

  section("Not offered");
  L.push("No sign-in or key is offered for these: their current first-party authorization documentation could not be read during the build, so there is no flow to connect them (UNVERIFIED in src/connections/catalog.ts). Their reads and writes stay out of live use.", "");
  for (const [id, why] of Object.entries(UNVERIFIED)) L.push(`- **${id}**: ${why}`);
  L.push("");
  return L.join("\n");

  function envNames(id: SignInId): string[] {
    const k = SIGN_INS[id].envKey;
    return [`OV_OAUTH_${k}_CLIENT_ID`, `OV_OAUTH_${k}_CLIENT_SECRET`, ...(id === "meta" ? ["OV_OAUTH_META_CONFIG_ID"] : [])];
  }

  function renderStep(s: Step, i: number) {
    L.push(`### ${i}. ${s.title}`, "", `**Unlocks:** ${s.unlocks}`, "");
    for (const p of s.prepare ?? []) L.push(`- ${p}`);
    if (s.prepare?.length) L.push("");
    for (const id of s.signIns ?? []) {
      const g = SIGN_INS[id];
      const products = Object.keys(g.products);
      L.push(`**Before you start, at the provider:** ${CONSOLE[id]}.`, "");
      L.push(`**Redirect URL to register in that app:** \`<OV_PUBLIC_URL>/api/connect/${id}/callback\` (exactly; one per environment).`, "");
      L.push(`**Settings:** ${envNames(id).map((e) => `\`${e}\``).join(", ")}, in Vercel → Settings → Environment Variables (Production, Sensitive), then Redeploy. Until they are set, the dashboard shows "needs ${envNames(id).slice(0, 2).join(" and ")}" next to ${g.title}.`, "");
      L.push(`**On the dashboard:** ${DASH} → **Connect an account** → ${g.title} → **Connect for Legiit** (or **Connect for Chris personal**, owner only) → approve at ${g.title.split(" (")[0]} → back on the dashboard, **Found, not yet bound** → **Bind** each asset to the right identity → **Grant** with the operations below. The link asks for every product listed here; any can be unticked on the provider's screen, and only products whose scopes were all granted are used.`, "");
      L.push(`**Keeps working by:** ${g.refresh === "refresh_token" ? "a refresh token: no reconnect is needed unless the provider revokes it or its own end date passes" : g.refresh === "threads_self" ? "refreshing its own long-lived token before it ends" : "nothing: the provider offers no refresh, so the dashboard warns once before the end and someone reconnects"}.`, "");
      L.push("| Product | Channel | Scopes or permissions requested | Operations a grant can name |", "|---|---|---|---|");
      for (const p of products) {
        const ch = PRODUCT_CHANNEL[p] ?? "—";
        const ops = (providers.get(p) ?? []).map((o) => o.id);
        L.push(`| ${p} | ${ch} | ${cell([...g.baseScopes, ...g.products[p]!].join(" "))} | ${cell(ops.join(", ") || "—")} |`);
      }
      L.push("");
      ruleBlock(products);
      L.push(`Sources (read 2026-12-19): ${g.sources.map((x) => `[${x.title}](${x.url})`).join("; ")}.`, "");
    }
    for (const id of s.keys ?? []) {
      const k = API_KEY_PROVIDERS[id]!;
      L.push(`**${k.title}:** ${DASH} → **Connect an account** → **Paste a key** → ${k.title}. Key: ${k.secret}. Account: the ${k.externalId}${k.meta ? `. Also: ${Object.values(k.meta).join("; ")}` : ""}. Then **Bind** and **Grant** with: ${cell((providers.get(id) ?? []).map((o) => o.id).join(", ") || "—")} (channel ${PRODUCT_CHANNEL[id] ?? "—"}).`, "");
      ruleBlock([id]);
    }
    for (const key of s.appKeys ?? []) {
      const a = APP_KEYS[key]!;
      L.push(`**${a.title}** (application key, no account): ${DASH} → **Connect an account** → **Paste a key** → ${a.title}. Used by ${a.usedBy}.`, "");
    }
    if (s.settings?.length && !s.signIns?.length) L.push(`**Settings:** ${s.settings.map((e) => `\`${e}\``).join(", ")}.`, "");
    else if (s.settings?.length) L.push(`**Also:** ${s.settings.map((e) => `\`${e}\``).join(", ")}.`, "");
    for (const t of s.todo ?? []) L.push(`- ${t}`);
    if (s.todo?.length) L.push("");
    for (const c of s.check ?? []) L.push(`- **Check:** ${c}`);
    if (s.check?.length) L.push("");
  }

  function ruleBlock(products: string[]) {
    const ops = products.flatMap((p) => providers.get(p) ?? []);
    if (!ops.length) return;
    L.push("<details><summary>Platform rules for these operations (read 2026-12-19)</summary>", "", ...rules(ops), "", "</details>", "");
  }
}
