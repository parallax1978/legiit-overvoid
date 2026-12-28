"use server";
/**
 * Dashboard form actions. Each one resolves the signed-in person, calls the checked service function and returns to
 * the page with a short notice. A purchase approval without the second sign-in step goes to that step first.
 */
import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { AuthRequired, Forbidden, StepUpRequired } from "../web/session";
import * as w from "../web/dashboard/write";
import { connectContext } from "../connections/routes";
import { ConnectNotConfigured } from "../connections/config";
import { BindRefused, ConnectInputError, StateRejected, bindCandidate, disconnect, rediscover, removeAppKey } from "../connections/service";
import { API_KEY_PROVIDERS, APP_KEYS, SIGN_IN_IDS, type SignInId } from "../connections/catalog";
import { CredentialRefused, applyApiKey, applyAppKey, applySettings, clearSettings, markStep, recheck } from "../connections/manage";
import { SettingRefused, forgetIntegrationSettings } from "../connections/settings";
import { integration, integrationFor } from "../connections/integrations";
import { parseExclusionLines } from "../core/policy/exclusions";
import { audienceOfList, audienceOfSegment, LIST_USES, parseAudienceLines, type ListUse } from "../core/email-audience";
import { ANSWER_SURFACES, parsePanelModelLines } from "../core/setup-settings";
import { brandKitFrom } from "../media/brand";
import { withMembershipReads } from "../web/dashboard/grant-options";

type Done = { notice: string; anchor?: string };
const label = (k: string) => ({ review_a: "a reviewer's approval of the reply", review_b: "a reviewer's approval of the change", review_o: "a person's approval before it is published", rule_c: "Chris's own approval", purchase: "a purchase approval" })[k] ?? k;

/** Back to the screen the form was on, with the result and, where it helps, the part of the page that changed. */
function back(path: string, q: Record<string, string>, anchor?: string): never {
  const u = new URL(path, "http://x");
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  redirect(`${u.pathname}${u.search}${anchor ? `#${anchor}` : ""}`);
}

/** `home` is the screen that holds the form, for a request that names no other place to return to. */
async function run(form: FormData, home: string, fn: (ctx: { db: Awaited<ReturnType<typeof runtime>>["db"]; now: Date; s: Awaited<ReturnType<typeof currentSession>> }) => Promise<Done>): Promise<never> {
  const path = safePath(form.has("returnTo") ? String(form.get("returnTo")) : home);
  let done: Done;
  try {
    const deps = await runtime();
    done = await fn({ db: deps.db, now: deps.clock.now(), s: await currentSession() });
  } catch (e) {
    if (e instanceof AuthRequired) redirect("/sign-in");
    if (e instanceof StepUpRequired) redirect(`/auth/mfa?next=${encodeURIComponent(path)}`);
    if (e instanceof Forbidden || e instanceof w.InvalidInput) back(path, { error: e.message });
    if (e instanceof ConnectInputError || e instanceof BindRefused || e instanceof StateRejected || e instanceof ConnectNotConfigured || e instanceof CredentialRefused || e instanceof SettingRefused) back(path, { error: e.message });
    throw e;
  }
  revalidatePath("/", "layout");
  back(path, { notice: done.notice }, done.anchor);
}

/** Only a place inside this app, and only the view parts of its address: never a notice someone else wrote. */
function safePath(p: string): string {
  if (!p.startsWith("/") || p.startsWith("//") || p.includes("\\")) return "/";
  const u = new URL(p, "http://x");
  if (u.origin !== "http://x") return "/";
  u.searchParams.delete("notice");
  u.searchParams.delete("error");
  return `${u.pathname}${u.search}`;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};
const list = (f: FormData, k: string) => f.getAll(k).filter((x): x is string => typeof x === "string" && x.length > 0);
const optInt = (f: FormData, k: string) => (str(f, k) ? Number(str(f, k)) : undefined);

export async function decideAction(form: FormData) {
  return run(form, "/attention", async ({ db, now, s }) => {
    const verdict = str(form, "verdict");
    // Every form names the draft it showed for each entry ("<entry id>:<action id>"): a decision covers exactly it.
    const itemIds = list(form, "itemId");
    const shown = Object.fromEntries(list(form, "shown").map((x) => x.split(":") as [string, string]).filter((x) => x.length === 2));
    if (itemIds.some((id) => !shown[id])) throw new w.InvalidInput("the decision does not name the draft it was made on; reload the page and decide again");
    // A purchase form also names the full proposal it displayed ("<entry id>:<fingerprint>"); the server compares it.
    const purchase = Object.fromEntries(list(form, "purchase").map((x) => x.split(":") as [string, string]).filter((x) => x.length === 2));
    const r = await w.decide(db, s, { itemIds, verdict, kinds: list(form, "kind").length ? list(form, "kind") : undefined, note: str(form, "note") || undefined, shown, purchase }, now);
    const open = r.flatMap((x) => x.stillOpen);
    const what = verdict === "approve" ? "Approved" : "Rejected";
    return { notice: open.length ? `${what}. Still waiting for: ${[...new Set(open)].map(label).join(", ")}.` : `${what}.` };
  });
}

export async function reviewControlAction(form: FormData) {
  return run(form, "/settings/controls", async ({ db, s }) => {
    const control = str(form, "control");
    const on = str(form, "enabled") === "true";
    await w.setReviewControl(db, s, control, on);
    const name = control === "review_a" ? "Review replies" : control === "review_o" ? "Approve before publishing" : "Review changes to published content";
    return { notice: `${name} is now ${on ? "on" : "off"}.` };
  });
}

export async function pauseAction(form: FormData) {
  return run(form, "/settings/controls", async ({ db, s }) => {
    const paused = str(form, "paused") === "true";
    await w.setPause(db, s, { scopeKind: str(form, "scopeKind"), scopeId: str(form, "scopeId") || "*", paused, reason: str(form, "reason") || undefined });
    // What a pause does is unchanged: it holds queued work and stops no ad already running on a platform (D-036).
    return { notice: paused ? "Paused. Approved ads already running are not stopped by a pause: Spending lists any that can still spend, with how to stop each." : "Resumed." };
  });
}

export async function paidValuesAction(form: FormData) {
  return run(form, "/attention", async ({ db, now, s }) => {
    const locations = str(form, "locations").split(/[\s,]+/).filter(Boolean).map((x) => x.toUpperCase());
    const amount = str(form, "amount");
    await w.setPaidValues(
      db,
      s,
      str(form, "proposalId"),
      {
        amountMinor: amount ? Math.round(Number(amount) * 100) : undefined,
        currency: str(form, "currency").toUpperCase() || undefined,
        locations: locations.length ? locations : undefined,
        runDays: optInt(form, "runDays"),
      },
      now,
    );
    return { notice: "Values recorded. The new version will appear under Needs attention for its purchase approval." };
  });
}

export async function revokePurchaseAction(form: FormData) {
  return run(form, "/spending", async ({ db, now, s }) => {
    const r = await w.revokePurchase(db, s, str(form, "launchActionId"), str(form, "note") || undefined, now);
    return {
      notice: r.running
        ? "Approval revoked. The campaign is being paused at the platform and shows as pausing until the platform confirms it."
        : "Approval revoked. This launch will not be sent." };
  });
}

export async function instructionAction(form: FormData) {
  return run(form, "/settings/instructions", async ({ db, s }) => {
    const id = str(form, "id");
    if (id) {
      await w.setSharedInstructionActive(db, s, id, str(form, "active") === "true");
      return { notice: "Instruction updated." };
    }
    await w.addSharedInstruction(db, s, { scope: str(form, "scope") || "global", text: str(form, "text") });
    return { notice: "Instruction added." };
  });
}

export async function staffListAction(form: FormData) {
  return run(form, "/settings/lists", async ({ db, s }) => {
    const r = await w.setStaffList(db, s, str(form, "key"), str(form, "items"));
    return { notice: r.changed ? `${r.title} saved (${r.count}). Discovery uses it within a few minutes.` : `${r.title} is unchanged.` };
  });
}

/** Brand, sender and answer-panel settings: the outreach sender identity, the answer-panel models as "surface = model id" lines, or the brand kit. */
export async function setupSettingAction(form: FormData) {
  return run(form, "/settings/brand", async ({ db, now, s }) => {
    const key = str(form, "key");
    let value: unknown;
    if (key === "ai.panel.models" && ANSWER_SURFACES.some((x) => form.has(`panel:${x}`))) {
      value = Object.fromEntries(ANSWER_SURFACES.map((x) => [x, str(form, `panel:${x}`)]).filter(([, v]) => v));
    } else if (key === "ai.panel.models") {
      const lines = parsePanelModelLines(typeof form.get("models") === "string" ? String(form.get("models")) : "");
      if (!lines.ok) throw new w.InvalidInput(`Answer-panel models: ${lines.errors.join(" ")}`);
      value = lines.value;
    } else if (key === "brand.kit.legiit") {
      const file = form.get("logo");
      const sent = file instanceof File && file.size > 0;
      if (sent && file.size > 750_000) throw new w.InvalidInput("Legiit brand kit: the logo file is larger than 750 KB; a smaller PNG or JPEG is enough");
      // Without a new file the recorded logo stays.
      const logo = sent ? Buffer.from(await file.arrayBuffer()) : await w.recordedLogo(db, s);
      try {
        value = brandKitFrom({ name: str(form, "name"), accent: str(form, "accent"), text: str(form, "text"), background: str(form, "background"), logo });
      } catch (e) {
        throw new w.InvalidInput(`Legiit brand kit: ${(e as Error).message}`);
      }
    } else {
      value = { name: str(form, "name"), postalAddress: str(form, "postalAddress") || null, replyAddress: str(form, "replyAddress") || null };
    }
    const r = await w.setSetupSetting(db, s, key, value, now);
    return { notice: r.changed ? `${r.title} saved. Work waiting on it picks it up within a few minutes.` : `${r.title} is unchanged.` };
  });
}

/** A confirmed outage of a visits source (Results → Record a tracking outage). */
export async function visitOutageAction(form: FormData) {
  return run(form, "/results", async ({ db, now, s }) => {
    const r = await w.recordVisitSourceOutage(db, s, { source: str(form, "source"), site: str(form, "site") || null, from: str(form, "from"), to: str(form, "to"), reason: str(form, "reason") }, now);
    return { notice: r.queued ? `Outage recorded for ${r.site ?? "every site"} from ${r.from} to ${r.to}. The affected days are worked out again within a few minutes.` : "That outage is already recorded.", anchor: "outages" };
  });
}

export async function directionAction(form: FormData) {
  return run(form, "/strategy", async ({ db, s }) => {
    const id = str(form, "id");
    if (id) {
      await w.setDirectionStatus(db, s, id, str(form, "status"));
      return { notice: "Removed. Overvoid no longer follows it when it writes the plan.", anchor: "tell" };
    }
    await w.addDirection(db, s, str(form, "text"));
    return { notice: "Recorded. Overvoid follows it the next time the plan is written.", anchor: "tell" };
  });
}

export async function factAction(form: FormData) {
  return run(form, "/settings/facts", async ({ db, now, s }) => {
    const common = { key: str(form, "key") || undefined, sourceUrl: str(form, "sourceUrl"), excerpt: str(form, "excerpt") };
    const input =
      str(form, "kind") === "event"
        ? { kind: "event", ...common, title: str(form, "title"), startsAt: str(form, "startsAt"), products: list(form, "product"), speakerChris: str(form, "speakerChris") === "true", audience: str(form, "audience") || undefined }
        : { kind: "claim", ...common, statement: str(form, "statement") };
    const r = await w.recordFactEntry(db, s, input, now);
    return { notice: `Recorded ${r.key} as unverified. Nothing uses it until its source page is read and shows the excerpt${input.kind === "event" ? " and the title" : ""}.` };
  });
}

export async function prioritiesAction(form: FormData) {
  return run(form, "/settings/priorities", async ({ db, now, s }) => {
    const n = (k: string) => Number(str(form, k));
    const classes = Object.fromEntries(list(form, "product").map((p) => [p, str(form, `class:${p}`)]));
    await w.setPriorities(
      db,
      s,
      {
        classes,
        override: { minEvidence: n("minEvidence"), minRelevance: n("minRelevance"), maxHoursToClose: n("maxHoursToClose"), maxPrimaryDelayCost: n("maxPrimaryDelayCost") },
        weights: { primary: n("w:primary"), distant_third: n("w:distant_third"), eligible: n("w:eligible"), low: n("w:low") },
        rationale: str(form, "rationale"),
      },
      now,
    );
    return { notice: "Priorities saved as a new version." };
  });
}

export async function choiceAction(form: FormData) {
  return run(form, "/learning", async ({ db, now, s }) => {
    const raw = str(form, "value");
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    const src = str(form, "sourceUrl") ? [{ url: str(form, "sourceUrl"), title: str(form, "sourceTitle") || str(form, "sourceUrl"), readAt: str(form, "sourceReadAt"), applicability: str(form, "applicability") || str(form, "scope") }] : [];
    const kind = str(form, "sourceKind") === "research" ? "research" : "providerRequirements";
    const fp = str(form, "fpMetric") ? [{ metric: str(form, "fpMetric"), window: str(form, "fpWindow"), n: Number(str(form, "fpN") || 0), summary: str(form, "fpSummary") }] : [];
    const status = str(form, "status");
    const r = await w.setOperatingChoice(
      db,
      s,
      {
        key: str(form, "key"), scope: str(form, "scope"), value, unit: str(form, "unit"), status,
        basis: { providerRequirements: kind === "providerRequirements" ? src : [], research: kind === "research" ? src : [], firstParty: fp },
        method: str(form, "method"), changeTrigger: str(form, "changeTrigger"), rationale: str(form, "rationale"), uncertainty: str(form, "uncertainty"), applicability: str(form, "applicability"),
        trial: status === "trial" ? { startedAt: now.toISOString(), expiresAt: str(form, "trialExpiresAt"), bound: str(form, "trialBound") } : null,
      },
      now,
    );
    return { notice: r.written ? `Recorded version ${r.version}.` : "Unchanged: the value in force already says this." };
  });
}

export async function personAction(form: FormData) {
  return run(form, "/settings/people", async ({ db, s }) => {
    const id = str(form, "userId");
    const op = str(form, "op");
    if (op === "invite") {
      await w.invitePerson(db, s, { email: str(form, "email"), name: str(form, "name"), roles: list(form, "role") });
      return { notice: "Invitation recorded. They can sign in with that address." };
    }
    if (op === "roles") {
      await w.setPersonRoles(db, s, id, list(form, "role"));
      return { notice: "Roles updated." };
    }
    await w.setPersonActive(db, s, id, op === "activate");
    return { notice: op === "activate" ? "Reactivated." : "Deactivated." };
  });
}

export async function importContactsAction(form: FormData) {
  return run(form, "/accounts", async ({ db, now, s }) => {
    const contacts = str(form, "contacts")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => {
        const [email, ...rest] = l.split(",");
        return { email: (email ?? "").trim(), name: rest.join(",").trim() || null };
      });
    await w.requestContactsImport(db, s, { accountId: str(form, "accountId"), listRef: str(form, "listRef"), contacts, consent: str(form, "consent") }, now);
    return { notice: "Import requested. Only new, unsuppressed addresses are sent; an import that would cross the plan's contact tier is blocked and reported." };
  });
}

export async function grantAction(form: FormData) {
  return run(form, "/accounts", async ({ db, now, s }) => {
    const accountId = str(form, "accountId");
    if (str(form, "op") === "revoke") {
      await w.revokeGrant(db, s, accountId, now);
      return { notice: "Permission removed. Queued work for this account stops at once.", anchor: "permissions" };
    }
    const operations = withMembershipReads(list(form, "operations").flatMap((x) => x.split(/[\s,]+/)).filter(Boolean));
    if (!operations.length) throw new w.InvalidInput("Tick at least one thing this account may do, or press Remove permission to stop it.");
    const ex = parseExclusionLines(str(form, "exclusions"));
    if (ex.errors.length) throw new w.InvalidInput(`Exclusions not recorded: ${ex.errors.join("; ")}`);
    // Email accounts carry their audiences (lists, intents, first-party records); other accounts have no such field.
    // Where the provider's lists could be read, the person chose from them by name (D-108).
    const chosen = list(form, "listId").flatMap((id) => {
      const use = str(form, `listUse:${id}`);
      return use in LIST_USES ? [audienceOfList({ id, name: str(form, `listName:${id}`) }, use as ListUse)] : [];
    });
    // Their own segment of past or lapsed customers (D-115): one choice, written "<id> <name>".
    const seg = /^([A-Za-z0-9_-]{1,57}) (.+)$/s.exec(str(form, "customerSegment"));
    if (seg) chosen.push(audienceOfSegment({ id: seg[1]!, name: seg[2]! }));
    const au = form.has("listId") ? { list: chosen, errors: [] } : form.has("audiences") ? parseAudienceLines(str(form, "audiences")) : null;
    if (au?.errors.length) throw new w.InvalidInput(`Audiences not recorded: ${au.errors.join("; ")}`);
    await w.grantAccount(db, s, { accountId, operations, expiresAt: str(form, "expiresAt") ? new Date(str(form, "expiresAt")).toISOString() : undefined, exclusions: ex.list, ...(au ? { audiences: au.list } : {}) }, now);
    return { notice: "Permission saved. Work starts once each check passes; your reviews still apply.", anchor: "permissions" };
  });
}

export async function releaseJobClassAction(form: FormData) {
  return run(form, "/settings/diagnostics", async ({ db, now, s }) => {
    await w.releaseJobClass(db, s, str(form, "jobClass"), now);
    return { notice: "Released. This kind of work runs again and is held again if its usage runs far outside its range." };
  });
}

export async function replayJobAction(form: FormData) {
  return run(form, "/settings/diagnostics", async ({ db, now, s }) => {
    const r = await w.replayJob(db, s, str(form, "jobId"), now);
    return { notice: `Replayed: the ${r.jobClass} job runs within a few minutes and is checked as it always is.`, anchor: "dead-letter" };
  });
}

// Integrations. The value of a key is never echoed back; choosing an account records it and grants nothing.

/** The screen of the integration a form belongs to: only ids this app knows. */
const integrationOf = (form: FormData) => {
  const i = integration(str(form, "integration"));
  if (!i) throw new w.InvalidInput("Open the integration again and repeat this step.");
  return i;
};

export async function storeKeyAction(form: FormData) {
  return run(form, "/accounts", async ({ s }) => {
    const provider = str(form, "provider");
    const i = integrationFor(APP_KEYS[provider] ? { appKey: provider } : { provider });
    const id = i?.id ?? provider.replace(/[^a-z0-9_:]/g, "_");
    if (APP_KEYS[provider]) return { notice: await applyAppKey(await connectContext(), s, id, provider, str(form, "secret")) };
    // Overvoid's own page interface has no provider to issue a key: the app makes one, stores it and never shows it.
    const secret = provider === "site" && str(form, "create") === "true" ? randomBytes(32).toString("hex") : str(form, "secret");
    const meta = Object.fromEntries(Object.keys(API_KEY_PROVIDERS[provider]?.meta ?? {}).map((k) => [k, str(form, k)]));
    const r = await applyApiKey(await connectContext(), s, id, { provider, identity: str(form, "identity"), externalId: str(form, "externalId"), displayName: str(form, "displayName") || undefined, secret, meta });
    return { notice: r.message, anchor: "account" };
  });
}

/** Saves an integration's details (application ids and secrets, provider addresses, tracking ids). Owner only. */
export async function saveIntegrationAction(form: FormData) {
  return run(form, "/accounts", async ({ db, s }) => {
    const i = integrationOf(form);
    const signIn = SIGN_IN_IDS.find((x) => x === str(form, "signIn")) as SignInId | undefined;
    const values = Object.fromEntries(list(form, "setting").map((n) => [n, str(form, n)]));
    const notice = await applySettings(await connectContext(), s, signIn ? `app_${signIn}` : i.id, values);
    forgetIntegrationSettings(db);
    return { notice };
  });
}

export async function removeIntegrationSettingsAction(form: FormData) {
  return run(form, "/accounts", async ({ db, s }) => {
    const i = integrationOf(form);
    const names = list(form, "setting");
    const keys = list(form, "appKey");
    const signIn = SIGN_IN_IDS.find((x) => x === str(form, "signIn")) as SignInId | undefined;
    const said: string[] = [];
    if (names.length) {
      await clearSettings(await connectContext(), s, signIn ? `app_${signIn}` : i.id, names);
      said.push("Removed. Overvoid no longer uses these details, whatever is set on the server.");
    }
    for (const k of keys) {
      await removeAppKey(await connectContext(), s, k);
      said.push(`Removed the ${APP_KEYS[k]?.title ?? "key"}.`);
    }
    forgetIntegrationSettings(db);
    return { notice: said.join(" ") || "Nothing to remove." };
  });
}

export async function recheckAction(form: FormData) {
  return run(form, "/accounts", async ({ s }) => {
    const i = integrationOf(form);
    const r = await recheck(await connectContext(), s, i.id, { signIn: i.signIn, settings: (i.settings ?? []).map((x) => x.name), appKeys: (i.appKeys ?? []).map((x) => x.key), provider: i.keyProvider });
    if (r.outcome === "refused") throw new CredentialRefused(r.detail);
    return { notice: r.detail };
  });
}

export async function stepAction(form: FormData) {
  return run(form, "/accounts", async ({ s }) => {
    const i = integrationOf(form);
    const step = i.steps.find((x) => x.id === str(form, "step"));
    if (!step) throw new w.InvalidInput("Open the integration again and repeat this step.");
    const done = str(form, "done") === "true";
    await markStep(await connectContext(), s, i.id, step.id, done);
    return { notice: done ? "Step marked as done. You can leave and come back at any time." : "Step reopened.", anchor: "setup" };
  });
}

export async function bindAction(form: FormData) {
  return run(form, "/accounts", async ({ s }) => {
    await bindCandidate(await connectContext(), s, { candidateId: str(form, "candidateId"), identity: str(form, "identity") });
    return { notice: `Account chosen. Now choose what Overvoid may do with it; until you save that, nothing runs on it.`, anchor: "permissions" };
  });
}

export async function rediscoverAction(form: FormData) {
  return run(form, "/accounts", async ({ s }) => {
    const r = await rediscover(await connectContext(), s, str(form, "connectionId"));
    return { notice: `Looked again: ${r.candidates} account${r.candidates === 1 ? "" : "s"} found.${r.notes.length ? ` ${r.notes.join(" ")}` : ""}`, anchor: "account" };
  });
}

export async function disconnectAction(form: FormData) {
  return run(form, "/accounts", async ({ s }) => {
    const r = await disconnect(await connectContext(), s, { connectionId: str(form, "connectionId") });
    return { notice: `Disconnected and its stored credentials deleted.${r.accounts ? ` ${r.accounts} account${r.accounts === 1 ? "" : "s"} can do nothing until you connect again.` : ""}` };
  });
}

/** The model candidates and their provider-side names (AI Providers and Models). Owner only; each is tested before use. */
export async function modelConfigurationAction(form: FormData) {
  return run(form, "/accounts/ai", async ({ db, s }) => {
    const r = await w.setModelConfiguration(db, s, { candidates: str(form, "candidates"), aliases: str(form, "aliases") });
    return { notice: r.changed ? "Saved. A new model is used once it has passed its test; the models in use now keep working. Start the test with Test the models now. It is paid from your AI credit." : "Unchanged: that is already the configuration." };
  });
}

export async function testModelsAction(form: FormData) {
  return run(form, "/accounts/ai", async ({ db, s, now }) => {
    const r = await w.testModelsNow(db, s, {}, now);
    return { notice: r.queued ? "The test starts within a few minutes and continues by itself. It is paid from your AI credit." : "A test was already asked for a moment ago." };
  });
}
